"""
Shadow, Divergence, Trust Graduation & AI ops — finalDatabaseStruct.txt §3.3.11 / §3.3.15 / §3.3.16.

Deleted (no target equivalent): Agent, AgentRun, HumanReview.
"""
from __future__ import annotations

from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models

from apps.common.enums import (
    AgentKind,
    AgentMode,
    DivergenceStatus,
    LearningKind,
    ModelId,
)
from apps.common.models import TimestampedModel, UUIDPrimaryKeyModel
from apps.common.models import TenantScopedModel


class AgentRun(TenantScopedModel):
    """Portable execution record for pre-case and case-linked agent work."""

    case = models.ForeignKey(
        "claims.Case", on_delete=models.SET_NULL, null=True, blank=True, related_name="agent_runs"
    )
    visit = models.ForeignKey(
        "encounters.Visit", on_delete=models.CASCADE, null=True, blank=True, related_name="agent_runs"
    )
    agent = models.CharField(max_length=32, choices=AgentKind.choices)
    mode = models.CharField(max_length=32, choices=AgentMode.choices, default=AgentMode.SHADOW)
    status = models.CharField(max_length=32, default="Pending")
    started_at = models.DateTimeField(null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    error_message = models.TextField(blank=True, default="")
    execution_metadata = models.JSONField(default=dict, blank=True)
    model_provider = models.CharField(max_length=64, default="mock")
    input_tokens = models.PositiveIntegerField(default=0)
    output_tokens = models.PositiveIntegerField(default=0)

    class Meta:
        db_table = "agent_run"
        indexes = [models.Index(fields=["tenant", "agent", "status"])]


class ModelInvocationLog(UUIDPrimaryKeyModel):
    """One Bedrock model call — §3.3.15 model_invocation_log."""

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="model_invocation_logs",
        db_column="tenant_id",
    )
    agent = models.CharField(max_length=32, choices=AgentKind.choices)
    model = models.CharField(max_length=32, choices=ModelId.choices)
    prompt_version = models.TextField()
    input_tokens = models.IntegerField(default=0)
    output_tokens = models.IntegerField(default=0)
    cached = models.BooleanField(default=False)
    latency_ms = models.IntegerField(null=True, blank=True)
    guardrail_action = models.TextField(null=True, blank=True)
    tokenized = models.BooleanField(default=True)
    request_ref = models.TextField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "model_invocation_log"
        indexes = [
            models.Index(fields=["tenant", "created_at"]),
            models.Index(fields=["tenant", "agent", "model"]),
        ]


class AgentDecision(UUIDPrimaryKeyModel):
    """Structured agent decision for a case — §3.3.15 agent_decision (created_at only)."""

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="agent_decisions",
        db_column="tenant_id",
    )
    case = models.ForeignKey(
        "claims.Case",
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="agent_decisions",
        db_column="case_id",
    )
    visit = models.ForeignKey(
        "encounters.Visit",
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="agent_decisions",
    )
    agent_run = models.OneToOneField(
        AgentRun,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="decision_record",
    )
    agent = models.CharField(max_length=32, choices=AgentKind.choices)
    decision = models.TextField()
    explanation = models.TextField()
    # Deliberately plain text (e.g. 'PA-133'), NOT an FK — LLD §3.3.15 distinguishes
    # this from case.rule_cited/eligibility_check_item.rule_applied/
    # rule_layer_result.rule, which are FK rule(id).
    rule_cited = models.TextField(null=True, blank=True)
    readiness_score = models.IntegerField(
        null=True,
        blank=True,
        validators=[MinValueValidator(0), MaxValueValidator(100)],
    )
    model_invocation = models.ForeignKey(
        ModelInvocationLog,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        db_column="model_invocation_id",
        related_name="agent_decisions",
    )
    inputs_ref = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "agent_decision"
        constraints = [
            models.CheckConstraint(
                condition=models.Q(readiness_score__isnull=True)
                | models.Q(readiness_score__gte=0, readiness_score__lte=100),
                name="chk_agent_decision_readiness_score_0_100",
            ),
        ]
        indexes = [
            models.Index(fields=["tenant", "case"]),
            models.Index(fields=["model_invocation"]),
        ]


class AIInvocation(TenantScopedModel):
    """Non-PHI trace for one provider-neutral model gateway call."""

    agent_run = models.ForeignKey(AgentRun, on_delete=models.CASCADE, related_name="ai_invocations")
    visit = models.ForeignKey(
        "encounters.Visit", on_delete=models.CASCADE, null=True, blank=True, related_name="ai_invocations"
    )
    eligibility_check = models.ForeignKey(
        "eligibility.EligibilityCheck",
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="ai_invocations",
    )
    task = models.CharField(max_length=128)
    provider = models.CharField(max_length=64)
    model_identifier = models.CharField(max_length=255, blank=True, default="")
    prompt_version = models.CharField(max_length=64)
    status = models.CharField(max_length=32, default="STARTED")
    started_at = models.DateTimeField()
    completed_at = models.DateTimeField(null=True, blank=True)
    latency_ms = models.PositiveIntegerField(default=0)
    input_tokens = models.PositiveIntegerField(default=0)
    output_tokens = models.PositiveIntegerField(default=0)
    guardrail_status = models.CharField(max_length=32, blank=True, default="")
    error_category = models.CharField(max_length=64, blank=True, default="")
    request_id = models.CharField(max_length=255, blank=True, default="")
    correlation_id = models.CharField(max_length=128, blank=True, default="")
    metadata = models.JSONField(default=dict, blank=True)

    class Meta:
        db_table = "ai_invocation"
        indexes = [models.Index(fields=["tenant", "task", "started_at"])]


class ShadowComparison(TimestampedModel):
    """Shadow-mode agent vs human decision comparison — §3.3.11."""

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="shadow_comparisons",
        db_column="tenant_id",
    )
    case = models.ForeignKey(
        "claims.Case",
        on_delete=models.CASCADE,
        related_name="shadow_comparisons",
        db_column="case_id",
    )
    human_decision = models.TextField()
    agent_decision = models.TextField()
    is_divergence = models.BooleanField()
    resolved = models.BooleanField(default=False)
    detected_at = models.DateTimeField()

    class Meta:
        db_table = "shadow_comparison"
        indexes = [
            models.Index(fields=["tenant", "case"]),
            models.Index(fields=["tenant", "is_divergence", "resolved"]),
        ]


class Divergence(TimestampedModel):
    """Triaged agent↔human divergence — §3.3.11 (audit columns, no deleted_at)."""

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="divergences",
        db_column="tenant_id",
    )
    case = models.ForeignKey(
        "claims.Case",
        on_delete=models.CASCADE,
        related_name="divergences",
        db_column="case_id",
    )
    shadow_comparison = models.ForeignKey(
        ShadowComparison,
        on_delete=models.CASCADE,
        related_name="divergences",
        db_column="shadow_comparison_id",
    )
    agent = models.TextField()
    payer = models.TextField()
    status = models.CharField(
        max_length=32,
        choices=DivergenceStatus.choices,
        default=DivergenceStatus.OPEN,
    )
    detected_at = models.DateTimeField()
    created_by = models.CharField(max_length=128, blank=True, default="")
    updated_by = models.CharField(max_length=128, blank=True, default="")

    class Meta:
        db_table = "divergence"
        indexes = [
            models.Index(fields=["tenant", "status"]),
            models.Index(fields=["shadow_comparison"]),
            models.Index(fields=["agent", "payer"]),
        ]


class DivergenceResolution(UUIDPrimaryKeyModel):
    """WP-66 resolution of a divergence — §3.3.11."""

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="divergence_resolutions",
        db_column="tenant_id",
    )
    divergence = models.OneToOneField(
        Divergence,
        on_delete=models.CASCADE,
        related_name="resolution",
        db_column="divergence_id",
    )
    category = models.ForeignKey(
        "rules.ResolutionCategory",
        on_delete=models.PROTECT,
        db_column="category",
        to_field="key",
        related_name="divergence_resolutions",
    )
    notes = models.TextField()
    rules_engine_change = models.BooleanField(default=False)
    created_rule = models.ForeignKey(
        "rules.Rule",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        db_column="created_rule_id",
        related_name="divergence_resolutions_created",
    )
    resolved_by = models.ForeignKey(
        "accounts.AppUser",
        on_delete=models.PROTECT,
        related_name="divergence_resolutions",
        db_column="resolved_by",
    )
    resolved_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "divergence_resolution"
        indexes = [
            models.Index(fields=["tenant", "category"]),
        ]


class GraduationCell(TimestampedModel):
    """Per-agent × per-payer trust-graduation state — §3.3.11."""

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="graduation_cells",
        db_column="tenant_id",
    )
    agent_id = models.TextField()
    payer = models.TextField()
    mode = models.CharField(
        max_length=32, choices=AgentMode.choices, default=AgentMode.SHADOW
    )
    accuracy = models.DecimalField(max_digits=5, decimal_places=2)
    cases = models.IntegerField(default=0)

    class Meta:
        db_table = "graduation_cell"
        constraints = [
            models.UniqueConstraint(
                fields=["tenant", "agent_id", "payer"],
                name="uniq_graduation_cell_tenant_agent_payer",
            )
        ]
        indexes = [
            models.Index(fields=["tenant", "mode"]),
        ]


TrustGraduation = GraduationCell


class LearningEvent(UUIDPrimaryKeyModel):
    """Learning-feed item — §3.3.16 learning_event."""

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="learning_events",
        db_column="tenant_id",
    )
    date = models.DateTimeField()
    kind = models.CharField(max_length=32, choices=LearningKind.choices)
    title = models.TextField()
    detail = models.TextField()
    impact = models.TextField(null=True, blank=True)
    href = models.TextField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "learning_event"
        indexes = [
            models.Index(fields=["tenant", "date"]),
        ]


# Deleted models (no target-schema equivalent): Agent, AgentRun, HumanReview
