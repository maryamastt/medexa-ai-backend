"""
Reconciliation — finalDatabaseStruct.txt §3.3.8.

Models: Remittance, RemitLine, Reconciliation, Variance.
Deleted (no target equivalent): DenialHandoff, LedgerEntry, ReconciliationReview.
"""
from __future__ import annotations

from django.db import models
from django.utils import timezone

from apps.common.enums import ReconStatus, RemitLineStatus
from apps.common.models import TenantScopedModel, UUIDPrimaryKeyModel


class Remittance(TenantScopedModel):
    """Ingested Remittance.Advice for a submitted claim."""

    claim_submission = models.ForeignKey(
        "claim_submission.ClaimSubmission",
        on_delete=models.CASCADE,
        related_name="remittances",
        db_column="claim_submission_id",
    )
    payment_reference = models.TextField()
    id_payer = models.TextField(null=True, blank=True)
    date_settlement = models.DateField()
    xml_s3_key = models.TextField()
    received_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "remittance"
        indexes = [
            models.Index(fields=["tenant", "claim_submission"]),
            models.Index(fields=["payment_reference"]),
        ]


class RemitLine(UUIDPrimaryKeyModel):
    """Per-activity settlement line from a remittance (tenant + created_at only)."""

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="remit_lines",
        db_column="tenant_id",
    )
    remittance = models.ForeignKey(
        Remittance,
        on_delete=models.CASCADE,
        related_name="lines",
        db_column="remittance_id",
    )
    activity_id = models.TextField()
    code = models.TextField()
    net_aed = models.DecimalField(max_digits=12, decimal_places=2)
    payment_amount_aed = models.DecimalField(max_digits=12, decimal_places=2)
    denial_code = models.ForeignKey(
        "claims.DenialCode",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        db_column="denial_code",
        to_field="code",
        related_name="remit_lines",
    )
    status = models.CharField(max_length=32, choices=RemitLineStatus.choices)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "remit_line"
        indexes = [
            models.Index(fields=["tenant", "remittance"]),
            models.Index(fields=["denial_code"]),
        ]


# Back-compat alias during cutover.
RemittanceLine = RemitLine


class Reconciliation(TenantScopedModel):
    """Billed-vs-paid reconciliation for a claim."""

    case = models.ForeignKey(
        "claims.Case",
        on_delete=models.CASCADE,
        related_name="reconciliations",
        db_column="case_id",
    )
    claim_id = models.TextField()
    payer = models.ForeignKey(
        "claims.Payer",
        on_delete=models.PROTECT,
        related_name="reconciliations",
        db_column="payer_id",
    )
    billed_aed = models.DecimalField(max_digits=12, decimal_places=2)
    paid_aed = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    variance_aed = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    status = models.CharField(
        max_length=32,
        choices=ReconStatus.choices,
        default=ReconStatus.UNMATCHED,
    )
    posted_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "reconciliation"
        indexes = [
            models.Index(fields=["tenant", "case"]),
            models.Index(fields=["tenant", "claim_id"]),
            models.Index(fields=["tenant", "status"]),
            models.Index(fields=["payer"]),
        ]


class Variance(TenantScopedModel):
    """Underpayment/shortfall line-item against a reconciliation."""

    reconciliation = models.ForeignKey(
        Reconciliation,
        on_delete=models.CASCADE,
        related_name="variances",
        db_column="reconciliation_id",
    )
    remit_line = models.ForeignKey(
        RemitLine,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="variances",
        db_column="remit_line_id",
    )
    amount_aed = models.DecimalField(max_digits=12, decimal_places=2)
    denial_code = models.ForeignKey(
        "claims.DenialCode",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        db_column="denial_code",
        to_field="code",
        related_name="variances",
    )
    reason = models.TextField(null=True, blank=True)
    routed_to_appeal = models.BooleanField(default=False)
    appeal = models.ForeignKey(
        "denials.Appeal",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        db_column="appeal_id",
        related_name="variances",
    )

    class Meta:
        db_table = "variance"
        indexes = [
            models.Index(fields=["tenant", "reconciliation"]),
            models.Index(fields=["denial_code"]),
            models.Index(fields=["appeal_id"]),
        ]
