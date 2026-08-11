"""
Denial, Appeals & Recovery — finalDatabaseStruct.txt §3.3.9.

Models: DenialCase, Appeal, ComplaintCase, RecoveryCase, HicalReport.
"""
from __future__ import annotations

from django.db import models

from apps.common.enums import (
    AppealAuthor,
    AppealStatus,
    ComplaintCategory,
    ComplaintIntakeSource,
    ComplaintStatus,
    DenialCategory,
    HicalStatus,
    RecoveryReason,
    RecoveryStatus,
    SubrogationTarget,
)
from apps.common.models import TenantScopedModel


class DenialCase(TenantScopedModel):
    """Payer-denied claim entering the appeal pipeline."""

    case = models.ForeignKey(
        "claims.Case",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="denial_cases",
        db_column="case_id",
    )
    claim_id = models.TextField()
    payer = models.ForeignKey(
        "claims.Payer",
        on_delete=models.PROTECT,
        related_name="denial_cases",
        db_column="payer_id",
    )
    denial_code = models.ForeignKey(
        "claims.DenialCode",
        on_delete=models.PROTECT,
        db_column="denial_code",
        to_field="code",
        related_name="denial_cases",
    )
    category = models.CharField(max_length=64, choices=DenialCategory.choices)
    amount_aed = models.DecimalField(max_digits=12, decimal_places=2)
    deadline_at = models.DateTimeField(null=True, blank=True)
    winnability = models.DecimalField(
        max_digits=5, decimal_places=2, null=True, blank=True
    )
    status = models.CharField(
        max_length=32,
        choices=AppealStatus.choices,
        default=AppealStatus.DRAFT,
    )

    class Meta:
        db_table = "denial_case"
        indexes = [
            models.Index(fields=["tenant", "claim_id"]),
            models.Index(fields=["tenant", "status"]),
            models.Index(fields=["payer"]),
            models.Index(fields=["denial_code"]),
        ]

    def __str__(self):
        return self.claim_id


# Back-compat alias during cutover.
Denial = DenialCase


class Appeal(TenantScopedModel):
    """Drafted/submitted appeal against a denial."""

    denial_case = models.ForeignKey(
        DenialCase,
        on_delete=models.CASCADE,
        related_name="appeals",
        db_column="denial_case_id",
    )
    status = models.CharField(
        max_length=32,
        choices=AppealStatus.choices,
        default=AppealStatus.DRAFT,
    )
    drafted_by = models.CharField(max_length=16, choices=AppealAuthor.choices)
    evidence = models.JSONField(default=list, blank=True)
    regulatory_citation = models.TextField(null=True, blank=True)
    urgency_score = models.DecimalField(
        max_digits=5, decimal_places=2, null=True, blank=True
    )
    value_score = models.DecimalField(
        max_digits=5, decimal_places=2, null=True, blank=True
    )
    winnability_score = models.DecimalField(
        max_digits=5, decimal_places=2, null=True, blank=True
    )
    priority_score = models.DecimalField(
        max_digits=5, decimal_places=2, null=True, blank=True
    )
    submitted_at = models.DateTimeField(null=True, blank=True)
    outcome_at = models.DateTimeField(null=True, blank=True)
    recovered_aed = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )

    class Meta:
        db_table = "appeal"
        indexes = [
            models.Index(fields=["tenant", "denial_case"]),
            models.Index(fields=["tenant", "status"]),
            models.Index(fields=["tenant", "priority_score"]),
        ]


class ComplaintCase(TenantScopedModel):
    """Beneficiary/provider complaint or grievance."""

    case = models.ForeignKey(
        "claims.Case",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="complaint_cases",
        db_column="case_id",
    )
    category = models.CharField(max_length=64, choices=ComplaintCategory.choices)
    detail = models.TextField()
    status = models.CharField(
        max_length=64,
        choices=ComplaintStatus.choices,
        default=ComplaintStatus.LOGGED,
    )
    intake_source = models.CharField(
        max_length=32,
        choices=ComplaintIntakeSource.choices,
        default=ComplaintIntakeSource.MANUAL,
    )
    deadline_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "complaint_case"
        indexes = [
            models.Index(fields=["tenant", "status"]),
            models.Index(fields=["tenant", "category"]),
            models.Index(fields=["case"]),
        ]


# Back-compat alias during cutover.
Complaint = ComplaintCase


class RecoveryCase(TenantScopedModel):
    """Payer/DHIC-side recovery (clawback) of a prior payment."""

    case = models.ForeignKey(
        "claims.Case",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="recovery_cases",
        db_column="case_id",
    )
    reason = models.CharField(max_length=64, choices=RecoveryReason.choices)
    subrogation_target = models.CharField(
        max_length=64,
        choices=SubrogationTarget.choices,
        null=True,
        blank=True,
    )
    status = models.CharField(
        max_length=64,
        choices=RecoveryStatus.choices,
        default=RecoveryStatus.FLAGGED,
    )
    amount_aed = models.DecimalField(max_digits=12, decimal_places=2)
    fwa_flag = models.BooleanField(default=False)
    hical_required = models.BooleanField(default=False)

    class Meta:
        db_table = "recovery_case"
        indexes = [
            models.Index(fields=["tenant", "status"]),
            models.Index(fields=["tenant", "reason"]),
            models.Index(fields=["case"]),
        ]


class HicalReport(TenantScopedModel):
    """HICAL report of an FWA recovery to DHIC."""

    recovery_case = models.ForeignKey(
        RecoveryCase,
        on_delete=models.CASCADE,
        related_name="hical_reports",
        db_column="recovery_case_id",
    )
    denial_case = models.ForeignKey(
        DenialCase,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="hical_reports",
        db_column="denial_case_id",
    )
    report_ref = models.TextField()
    submitted_to = models.TextField(default="DHIC")
    law_reference = models.TextField(default="Law 11/2013")
    filed_at = models.DateTimeField(null=True, blank=True)
    status = models.CharField(
        max_length=32,
        choices=HicalStatus.choices,
        default=HicalStatus.DRAFT,
    )

    class Meta:
        db_table = "hical_report"
        constraints = [
            models.UniqueConstraint(
                fields=["tenant", "report_ref"],
                name="uniq_hical_report_tenant_report_ref",
            ),
        ]
        indexes = [
            models.Index(fields=["tenant", "recovery_case"]),
            models.Index(fields=["denial_case"]),
        ]
