"""
Claim Submission — finalDatabaseStruct.txt §3.3.7.

Models: ClaimSubmission, EclaimPayload, ScrubFinding, Resubmission.
"""
from __future__ import annotations

from django.db import models
from django.utils import timezone

from apps.common.enums import (
    ClaimSubmissionStatus,
    EclaimTransactionType,
    PreAuthDecision,
    ResubmissionStatus,
    ResubmissionType,
    ScrubSeverity,
)
from apps.common.models import TenantScopedModel, UUIDPrimaryKeyModel


class ClaimSubmission(TenantScopedModel):
    """Billing/submission work-item for an approved case."""

    case = models.ForeignKey(
        "claims.Case",
        on_delete=models.CASCADE,
        related_name="claim_submissions",
        db_column="case_id",
    )
    claim_id = models.TextField()
    payer = models.ForeignKey(
        "claims.Payer",
        on_delete=models.PROTECT,
        related_name="claim_submissions",
        db_column="payer_id",
    )
    tpa = models.ForeignKey(
        "claims.Tpa",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="claim_submissions",
        db_column="tpa_id",
    )
    gross_aed = models.DecimalField(max_digits=12, decimal_places=2)
    patient_share_aed = models.DecimalField(
        max_digits=12, decimal_places=2, default=0
    )
    net_aed = models.DecimalField(max_digits=12, decimal_places=2)
    status = models.CharField(
        max_length=32,
        choices=ClaimSubmissionStatus.choices,
        default=ClaimSubmissionStatus.SCRUBBING,
    )
    scrub_flags = models.IntegerField(default=0)
    disposition_flag = models.TextField(default="PRODUCTION")
    payment_reference = models.TextField(null=True, blank=True)
    submitted_at = models.DateTimeField(null=True, blank=True)
    acknowledged_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "claim_submission"
        constraints = [
            models.UniqueConstraint(
                fields=["tenant", "claim_id"],
                name="uniq_claim_submission_tenant_claim_id",
            ),
        ]
        indexes = [
            models.Index(fields=["tenant", "case"]),
            models.Index(fields=["tenant", "status"]),
            models.Index(fields=["payer"]),
        ]


class EclaimPayload(TenantScopedModel):
    """Rendered eClaimLink XML transaction metadata + S3 key."""

    claim_submission = models.ForeignKey(
        ClaimSubmission,
        on_delete=models.CASCADE,
        related_name="eclaim_payloads",
        db_column="claim_submission_id",
    )
    transaction_type = models.CharField(
        max_length=32, choices=EclaimTransactionType.choices
    )
    sender_id = models.TextField()
    receiver_id = models.TextField()
    payer_id = models.TextField()
    xml_s3_key = models.TextField()
    signature_ref = models.TextField(null=True, blank=True)
    generated_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "eclaim_payload"
        indexes = [
            models.Index(fields=["tenant", "claim_submission"]),
        ]


class ScrubFinding(UUIDPrimaryKeyModel):
    """Single BRVR edit from pre-submission scrubbing (tenant + created_at only)."""

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="scrub_findings",
        db_column="tenant_id",
    )
    claim_submission = models.ForeignKey(
        ClaimSubmission,
        on_delete=models.CASCADE,
        related_name="scrub_findings",
        db_column="claim_submission_id",
    )
    brvr_rule = models.ForeignKey(
        "rules.BrvrRule",
        on_delete=models.PROTECT,
        db_column="brvr_rule_id",
        to_field="ecl_vr_id",
        related_name="scrub_findings",
    )
    object = models.TextField()
    element = models.TextField(null=True, blank=True)
    message = models.TextField()
    severity = models.CharField(max_length=32, choices=ScrubSeverity.choices)
    fix = models.TextField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "scrub_finding"
        indexes = [
            models.Index(fields=["tenant", "claim_submission"]),
            models.Index(fields=["brvr_rule"]),
        ]


class Resubmission(TenantScopedModel):
    """Corrected eClaim re-lodged after override or technical rejection."""

    case = models.ForeignKey(
        "claims.Case",
        on_delete=models.CASCADE,
        related_name="resubmissions",
        db_column="case_id",
    )
    claim_submission = models.ForeignKey(
        ClaimSubmission,
        on_delete=models.CASCADE,
        related_name="resubmissions",
        db_column="claim_submission_id",
    )
    status = models.CharField(
        max_length=32,
        choices=ResubmissionStatus.choices,
        default=ResubmissionStatus.SUBMITTED,
    )
    corrected_decision = models.CharField(
        max_length=32, choices=PreAuthDecision.choices
    )
    notes = models.TextField(null=True, blank=True)
    # LLD §3.9.3 Resubmission element
    resubmission_type = models.CharField(
        max_length=32,
        choices=ResubmissionType.choices,
        null=True,
        blank=True,
    )
    comment = models.TextField(null=True, blank=True)
    attachment_s3_key = models.TextField(null=True, blank=True)
    submitted_at = models.DateTimeField(default=timezone.now)
    resolved_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "resubmission"
        indexes = [
            models.Index(fields=["tenant", "case"]),
            models.Index(fields=["tenant", "claim_submission"]),
            models.Index(fields=["tenant", "status"]),
        ]
