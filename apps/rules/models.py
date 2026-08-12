"""
Rules & Exceptions Engine — finalDatabaseStruct.txt §3.3.10.

Deleted (no target equivalent): RuleCitation.
"""
from __future__ import annotations

from django.db import models
from django.utils import timezone

from apps.common.enums import (
    RegulatoryAuthority,
    RegulatoryCategory,
    RuleLayerOutcome,
    RuleSource,
    RuleStatus,
    WorkflowStep,
)
from apps.common.models import SoftDeleteModel, UUIDPrimaryKeyModel


class Rule(SoftDeleteModel):
    """
    Rules Engine entry. tenant NULL = Medexa-global; non-null = tenant-scoped.
    SoftDeleteModel + nullable tenant (not TenantScopedModel) — §3.3.10.
    """

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="rules",
        db_column="tenant_id",
    )
    code = models.TextField()
    source = models.CharField(
        max_length=32, choices=RuleSource.choices, default=RuleSource.MEDEXA
    )
    payer = models.TextField(null=True, blank=True)
    workflow_step = models.CharField(max_length=32, choices=WorkflowStep.choices)
    scope = models.TextField()
    # Structured selector (API spec §5.10 RuleSelector) — what WP-105's matcher
    # actually filters/ranks on. `scope` above stays as the human-readable
    # description for the authoring UI; these are the queryable dimensions.
    # An absent value means "any" (matches everything), per RuleSelector's own
    # contract; a present, more-specific value beats an absent one at matching
    # time (payer-specific over All-payers is the same rule applied here).
    procedure_codes = models.JSONField(
        default=list,
        blank=True,
        help_text="[{system, code}, ...]; empty = applies to any procedure.",
    )
    encounter_class = models.TextField(null=True, blank=True)
    facility_id = models.TextField(
        null=True,
        blank=True,
        help_text="Free-text for now — no facility directory model exists yet; promote to an FK once one does.",
    )
    condition = models.TextField()
    handling = models.TextField()
    provenance = models.TextField()
    status = models.CharField(
        max_length=32, choices=RuleStatus.choices, default=RuleStatus.ACTIVE
    )
    added_from = models.TextField(null=True, blank=True)
    effective_from = models.DateField(null=True, blank=True)
    effective_to = models.DateField(null=True, blank=True)
    created_by = models.CharField(max_length=128, blank=True, default="")
    updated_by = models.CharField(max_length=128, blank=True, default="")

    class Meta:
        db_table = "rule"
        constraints = [
            models.UniqueConstraint(
                fields=["tenant", "code"], name="uniq_rule_tenant_code"
            )
        ]
        indexes = [
            models.Index(fields=["payer", "workflow_step"]),
            models.Index(fields=["status"]),
        ]

    def __str__(self):
        return self.code

    @property
    def rule_code(self):
        return self.code


class RuleVersion(UUIDPrimaryKeyModel):
    """
    Immutable versioned rule definition — §3.3.10 rule_version, extended with
    the flat fields the API spec's RuleVersion actually documents (§5.10):
    condition/outcome/reason_code/text/published_by/published_at, plus
    effective_to so a version's own window is explicit rather than only
    inferred from "the next version's effective_date". No PATCH exists on
    rule logic anywhere in the API — a row here is never edited once created,
    only superseded by a new version, which is what makes every past decision
    replayable against the exact text that produced it.
    """

    rule = models.ForeignKey(
        Rule,
        on_delete=models.CASCADE,
        related_name="versions",
        db_column="rule_id",
    )
    version = models.IntegerField()
    ruleset_version = models.TextField()
    effective_date = models.DateField()
    effective_to = models.DateField(
        null=True,
        blank=True,
        help_text="Set automatically when the next version is published; NULL = open-ended (the current version).",
    )
    # Machine-evaluable condition as a single small expression string, e.g.
    # "documents.imaging == null" (API spec §5.10 example) — parsed by
    # engine/conditions.py via a restricted-AST walk, never eval()'d.
    condition = models.TextField(
        blank=True,
        default="",
        help_text="Restricted boolean expression over the evaluation context, e.g. 'documents.imaging == null'.",
    )
    outcome = models.CharField(
        max_length=32, choices=RuleLayerOutcome.choices, blank=True, default=""
    )
    reason_code = models.CharField(
        max_length=64,
        blank=True,
        default="",
        help_text="Short machine code for the outcome, e.g. 'MISSING_IMAGING' — not a fixed enum, free-form per rule.",
    )
    text = models.TextField(
        null=True,
        blank=True,
        help_text="Human-readable rule text, quoted verbatim where the source is an external register.",
    )
    published_by = models.CharField(max_length=128, blank=True, default="")
    # Plain default=now rather than auto_now_add: same "set once at creation,
    # never touched again" semantics, but a static default doesn't force an
    # interactive one-off-default prompt when this field lands on a table
    # that may already have rows (auto_now_add does, since Django can't
    # assume "now" is right for backfilling history).
    published_at = models.DateTimeField(default=timezone.now)
    # Escape hatch for the rare predicate a single condition string can't
    # express (multi-branch logic, nested aggregates, etc.) — optional by
    # design, not the primary mechanism (API spec has no jsonb condition).
    definition = models.JSONField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "rule_version"
        constraints = [
            models.UniqueConstraint(
                fields=["rule", "version"], name="uniq_rule_version"
            )
        ]
        indexes = [
            models.Index(fields=["rule", "effective_date"]),
            models.Index(fields=["rule", "effective_to"]),
        ]


class BrvrRule(SoftDeleteModel):
    """eClaimLink BRVR register row (global) — §3.3.10."""

    ecl_vr_id = models.TextField(unique=True)
    object = models.TextField()
    element = models.TextField()
    rule = models.TextField()
    transactions = models.JSONField(default=list, blank=True)
    local = models.BooleanField(default=False)

    class Meta:
        db_table = "brvr_rule"
        indexes = [
            models.Index(fields=["object", "element"]),
        ]

    def __str__(self):
        return self.ecl_vr_id


class RegulatoryRule(SoftDeleteModel):
    """DHA/DHIC regulatory ruleset (global) — §3.3.10."""

    key = models.TextField(unique=True)
    category = models.CharField(max_length=32, choices=RegulatoryCategory.choices)
    title = models.TextField()
    short_label = models.TextField(null=True, blank=True)
    citation = models.TextField()
    summary = models.TextField()
    full_text = models.TextField()
    deadline_days = models.IntegerField(null=True, blank=True)
    stages = models.JSONField(null=True, blank=True)
    penalty_aed = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    penalty_note = models.TextField(null=True, blank=True)
    authority = models.CharField(
        max_length=16,
        choices=RegulatoryAuthority.choices,
        default=RegulatoryAuthority.DHA,
    )
    custom = models.BooleanField(default=False)
    rule = models.ForeignKey(
        Rule,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        db_column="rule_id",
        related_name="regulatory_detail",
        help_text=(
            "Set when this regulation is also evaluated as an executable "
            "Layer-2 (DHA/NABIDH) rule, linking it to the versioned "
            "rule/rule_version pair used by RuleLayerResult. Left null for "
            "citation-only regulatory content (e.g. grievance/complaint text) "
            "that never fires as a rule."
        ),
    )

    class Meta:
        db_table = "regulatory_rule"
        indexes = [
            models.Index(fields=["category"]),
        ]

    def __str__(self):
        return self.key


class AdmissionRule(SoftDeleteModel):
    """Inpatient admission / continued-stay rule — §3.3.10 (nullable tenant)."""

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="admission_rules",
        db_column="tenant_id",
    )
    code = models.TextField()
    payer = models.TextField()
    scope = models.TextField()
    condition = models.TextField()
    handling = models.TextField()
    provenance = models.TextField()
    status = models.CharField(
        max_length=32, choices=RuleStatus.choices, default=RuleStatus.ACTIVE
    )
    added_from = models.TextField(null=True, blank=True)
    created_by = models.CharField(max_length=128, blank=True, default="")
    updated_by = models.CharField(max_length=128, blank=True, default="")
    rule = models.ForeignKey(
        Rule,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        db_column="rule_id",
        related_name="admission_detail",
        help_text="Links this inpatient rule to its rule/rule_version pair for RuleLayerResult citation.",
    )

    class Meta:
        db_table = "admission_rule"
        constraints = [
            models.UniqueConstraint(
                fields=["tenant", "code"], name="uniq_admission_rule_tenant_code"
            )
        ]
        indexes = [
            models.Index(fields=["payer"]),
        ]

    def __str__(self):
        return self.code


class ResolutionCategory(UUIDPrimaryKeyModel):
    """WP-66 override / divergence-resolution category lookup (global) — §3.3.10."""

    key = models.TextField(unique=True)
    label = models.TextField()
    rules_engine_change = models.BooleanField(default=False)
    sort_order = models.IntegerField(default=0)

    class Meta:
        db_table = "resolution_category"
        ordering = ["sort_order", "key"]

    def __str__(self):
        return self.key


# Deleted models (no target-schema equivalent): RuleCitation
