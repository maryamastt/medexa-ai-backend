"""
Eligibility — finalDatabaseStruct.txt §3.3.5.

Models: EligibilityCheck, EligibilityCheckItem, EligibilityBenefit.
"""
from __future__ import annotations

from django.db import models
from django.conf import settings
from django.core.validators import MaxValueValidator, MinValueValidator

from apps.common.enums import (
    EligibilityCheckType,
    EligibilityItemResult,
    EligibilityOutcome,
    EligibilityStatus,
    NetworkStatus,
)
from apps.common.models import TenantScopedModel


class EligibilityCheck(TenantScopedModel):
    """
    One coverage/eligibility verification transaction — re-pointed onto the visit
    (§3.3.18 amendment): eligibility is verified at check-in, per department,
    before any case exists. `case` becomes a nullable back-reference written
    only once the visit's signed note creates a case.
    """

    visit = models.ForeignKey(
        "encounters.Visit",
        on_delete=models.CASCADE,
        related_name="eligibility_checks",
        db_column="visit_id",
    )
    case = models.ForeignKey(
        "claims.Case",
        on_delete=models.CASCADE,
        related_name="eligibility_checks",
        db_column="case_id",
        null=True,
        blank=True,
    )
    coverage = models.ForeignKey(
        "claims.Coverage",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="eligibility_checks",
    )
    agent_run = models.OneToOneField(
        "agents.AgentRun",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="eligibility_check",
    )
    department = models.TextField()
    outcome = models.CharField(max_length=32, choices=EligibilityOutcome.choices)
    status = models.CharField(
        max_length=32,
        choices=EligibilityStatus.choices,
        default=EligibilityStatus.DRAFT,
    )
    verification_method = models.TextField()
    network_status = models.CharField(
        max_length=32,
        choices=NetworkStatus.choices,
        default=NetworkStatus.UNKNOWN,
    )
    effective_from = models.DateField(null=True, blank=True)
    effective_to = models.DateField(null=True, blank=True)
    deductible_aed = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    deductible_remaining_aed = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    referral_required = models.BooleanField(null=True, blank=True)
    auth_required = models.BooleanField(null=True, blank=True)
    uncertain_fields = models.JSONField(default=list, blank=True)
    confidence_score = models.FloatField(default=0.0)
    missing_information = models.JSONField(default=list, blank=True)
    explanation = models.TextField(blank=True, default="")
    payer_stated_reason = models.TextField(blank=True, default="")
    source = models.CharField(max_length=32, default="RULES_ONLY")
    readiness_score = models.IntegerField(
        default=0,
        validators=[MinValueValidator(0), MaxValueValidator(100)],
    )
    score_factors = models.JSONField(default=list, blank=True)
    recommendation = models.TextField(blank=True, default="")
    retry_metadata = models.JSONField(default=dict, blank=True)
    requested_cpt_code = models.CharField(max_length=32, blank=True, default="")
    service_description = models.CharField(max_length=600, blank=True, default="")
    benefit_category = models.CharField(max_length=128, blank=True, default="")
    advisory_context = models.JSONField(default=dict, blank=True)
    fhir_request_projection = models.JSONField(default=dict, blank=True)
    fhir_projection = models.JSONField(default=dict, blank=True)
    operation_id = models.UUIDField(null=True, blank=True, db_index=True)
    idempotency_key = models.CharField(max_length=255, null=True, blank=True)
    is_current = models.BooleanField(default=True, db_index=True)
    resolved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="resolved_eligibility_checks",
    )
    resolution_note = models.TextField(blank=True, default="")
    fhir_coverageeligibilityresponse_id = models.TextField(null=True, blank=True)
    requested_at = models.DateTimeField(null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)

    @property
    def fhir_coverageeligibilityresponse(self):
        """Compatibility name used by the EDCH integration for the CER projection."""
        return self.fhir_projection

    @fhir_coverageeligibilityresponse.setter
    def fhir_coverageeligibilityresponse(self, value):
        self.fhir_projection = value

    class Meta:
        db_table = "eligibility_check"
        indexes = [
            models.Index(fields=["tenant", "case"]),
            models.Index(fields=["status"]),
            models.Index(fields=["visit", "is_current", "-created_at"]),
        ]
        constraints = [
            models.UniqueConstraint(
                fields=["visit", "idempotency_key"],
                condition=models.Q(idempotency_key__isnull=False),
                name="uniq_eligibility_visit_idempotency",
            ),
        ]


class EligibilityCheckItem(TenantScopedModel):
    """One of the four traceable verification checks within an eligibility_check."""

    eligibility_check = models.ForeignKey(
        EligibilityCheck,
        on_delete=models.CASCADE,
        related_name="items",
        db_column="eligibility_check_id",
    )
    check_type = models.CharField(max_length=32, choices=EligibilityCheckType.choices)
    result = models.CharField(max_length=32, choices=EligibilityItemResult.choices)
    rule_applied = models.ForeignKey(
        "rules.Rule",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        db_column="rule_applied",
        related_name="eligibility_check_items",
    )
    detail = models.TextField(null=True, blank=True)
    rule_text = models.CharField(max_length=255, blank=True, default="")
    evidence = models.JSONField(default=dict, blank=True)
    failure_reason = models.TextField(blank=True, default="")

    class Meta:
        db_table = "eligibility_check_item"
        constraints = [
            models.UniqueConstraint(
                fields=["eligibility_check", "check_type"],
                name="uniq_eligibility_check_item_type",
            ),
        ]
        indexes = [
            models.Index(fields=["tenant"]),
        ]


class EligibilityBenefit(TenantScopedModel):
    """Point-in-time benefit sub-line captured with the eligibility snapshot."""

    eligibility_check = models.ForeignKey(
        EligibilityCheck,
        on_delete=models.CASCADE,
        related_name="benefits",
        db_column="eligibility_check_id",
    )
    category = models.TextField()
    covered = models.BooleanField()
    copay_aed = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    coinsurance_pct = models.DecimalField(
        max_digits=5, decimal_places=2, null=True, blank=True
    )
    limit_aed = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    remaining_aed = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    note = models.TextField(null=True, blank=True)
    source_reference = models.CharField(max_length=255, blank=True, default="")

    class Meta:
        db_table = "eligibility_benefit"
        indexes = [
            models.Index(fields=["tenant", "eligibility_check"]),
        ]


class EligibilityCandidate(TenantScopedModel):
    eligibility_check = models.ForeignKey(
        EligibilityCheck, on_delete=models.CASCADE, related_name="candidates"
    )
    reference = models.CharField(max_length=128)
    label = models.CharField(max_length=255)
    metadata = models.JSONField(default=dict, blank=True)

    class Meta:
        db_table = "eligibility_candidate"


class EligibilityRoutingIntent(TenantScopedModel):
    eligibility_check = models.OneToOneField(
        EligibilityCheck, on_delete=models.CASCADE, related_name="routing_intent"
    )
    visit = models.ForeignKey(
        "encounters.Visit", on_delete=models.CASCADE, related_name="eligibility_routing_intents"
    )
    route = models.CharField(max_length=32)
    status = models.CharField(max_length=32)
    reason = models.TextField(blank=True, default="")
    metadata = models.JSONField(default=dict, blank=True)

    class Meta:
        db_table = "eligibility_routing_intent"


class EligibilityBypass(TenantScopedModel):
    visit = models.ForeignKey(
        "encounters.Visit", on_delete=models.CASCADE, related_name="eligibility_bypasses"
    )
    bypass_check = models.OneToOneField(
        EligibilityCheck, on_delete=models.PROTECT, related_name="bypass_record"
    )
    justification = models.TextField()
    authorized_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="authorized_eligibility_bypasses",
    )
    bypassed_at = models.DateTimeField(auto_now_add=True)
    reconciled_at = models.DateTimeField(null=True, blank=True)
    reconciliation_check = models.ForeignKey(
        EligibilityCheck,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="reconciled_bypasses",
    )
    financial_disposition = models.CharField(max_length=32, blank=True, default="")
    financial_note = models.TextField(blank=True, default="")

    class Meta:
        db_table = "eligibility_bypass"
        constraints = [
            models.UniqueConstraint(
                fields=["visit"],
                condition=models.Q(reconciled_at__isnull=True),
                name="uniq_open_eligibility_bypass_visit",
            )
        ]


class EligibilityReview(TenantScopedModel):
    """Eligibility-specific reviewer inbox without restoring the deleted generic Inbox."""

    visit = models.ForeignKey(
        "encounters.Visit", on_delete=models.CASCADE, related_name="eligibility_reviews"
    )
    eligibility_check = models.ForeignKey(
        EligibilityCheck, on_delete=models.CASCADE, related_name="reviews"
    )
    reason = models.TextField()
    priority = models.CharField(max_length=16, default="NORMAL")
    status = models.CharField(max_length=16, default="OPEN")
    reviewer = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="eligibility_reviews",
    )
    decision = models.CharField(max_length=32, blank=True, default="")
    explanation = models.TextField(blank=True, default="")
    resolved_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "eligibility_review"
        indexes = [models.Index(fields=["tenant", "status", "priority"])]
