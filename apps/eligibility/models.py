"""
Eligibility — finalDatabaseStruct.txt §3.3.5.

Models: EligibilityCheck, EligibilityCheckItem, EligibilityBenefit.
"""
from __future__ import annotations

from django.db import models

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
    fhir_coverageeligibilityresponse_id = models.TextField(null=True, blank=True)
    requested_at = models.DateTimeField(null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "eligibility_check"
        indexes = [
            models.Index(fields=["tenant", "case"]),
            models.Index(fields=["status"]),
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

    class Meta:
        db_table = "eligibility_benefit"
        indexes = [
            models.Index(fields=["tenant", "eligibility_check"]),
        ]
