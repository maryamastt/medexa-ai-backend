"""
EDCH adapter persistence (WP-43+).

Correlation rows let inbound translators (WP-46/47/48) match a clearinghouse
response to the originating eligibility check / case without leaking DHPO
transport into other apps.
"""
from __future__ import annotations

from django.db import models

from apps.common.models import TenantScopedModel


class EdchCorrelationStatus(models.TextChoices):
    QUEUED = "Queued", "Queued"
    DISPATCHED = "Dispatched", "Dispatched"
    AWAITING_RESPONSE = "AwaitingResponse", "AwaitingResponse"
    RESPONDED = "Responded", "Responded"
    FAILED = "Failed", "Failed"


class EdchCorrelationPurpose(models.TextChoices):
    ELIGIBILITY_ENQUIRY = "Eligibility.Enquiry", "Eligibility.Enquiry"
    PRIOR_REQUEST = "Prior.Request", "Prior.Request"
    CLAIM_SUBMISSION = "Claim.Submission", "Claim.Submission"


class EdchCorrelation(TenantScopedModel):
    """
    Outbound EDCH transaction correlation (WP-43).

    ``payload`` is tenant-scoped (same bar as ``coverage`` / ``eclaim_payload``).
    Do not log it — it may contain MemberID.
    """

    correlation_id = models.TextField()
    purpose = models.CharField(
        max_length=32,
        choices=EdchCorrelationPurpose.choices,
        default=EdchCorrelationPurpose.ELIGIBILITY_ENQUIRY,
    )
    status = models.CharField(
        max_length=32,
        choices=EdchCorrelationStatus.choices,
        default=EdchCorrelationStatus.QUEUED,
    )
    sender_id = models.TextField()
    receiver_id = models.TextField()
    payer_id = models.TextField()
    via_tpa = models.BooleanField(default=False)
    service_date = models.DateField(null=True, blank=True)
    procedure_code = models.TextField(null=True, blank=True)
    procedure_description = models.TextField(null=True, blank=True)
    payload = models.JSONField(default=dict, blank=True)
    eligibility_check = models.ForeignKey(
        "eligibility.EligibilityCheck",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="edch_correlations",
        db_column="eligibility_check_id",
    )
    visit = models.ForeignKey(
        "encounters.Visit",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="edch_correlations",
        db_column="visit_id",
    )
    case = models.ForeignKey(
        "claims.Case",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="edch_correlations",
        db_column="case_id",
    )
    dispatched_at = models.DateTimeField(null=True, blank=True)
    failure_reason = models.TextField(null=True, blank=True)
    ack_transaction_id = models.TextField(null=True, blank=True)
    transport_operation = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "edch_correlation"
        constraints = [
            models.UniqueConstraint(
                fields=["tenant", "correlation_id"],
                name="uniq_edch_correlation_tenant_correlation_id",
            ),
        ]
        indexes = [
            models.Index(fields=["tenant", "status"]),
            models.Index(fields=["tenant", "eligibility_check"]),
            models.Index(fields=["tenant", "purpose", "status"]),
        ]

    def __str__(self) -> str:
        return f"EdchCorrelation({self.correlation_id}, {self.purpose}, {self.status})"

    def __repr__(self) -> str:
        return (
            f"EdchCorrelation(id={self.pk!r}, correlation_id={self.correlation_id!r}, "
            f"purpose={self.purpose!r}, status={self.status!r}, "
            f"sender_id={self.sender_id!r}, receiver_id={self.receiver_id!r}, "
            f"payer_id={self.payer_id!r})"
        )


class EdchInboundSource(models.TextChoices):
    POLL = "poll", "poll"
    WEBHOOK = "webhook", "webhook"


class EdchInboundMessage(TenantScopedModel):
    """
    Idempotent inbound EDCH payload (WP-49).

    Translators (WP-46/47/48) consume these rows. Do not log ``body``.
    """

    message_id = models.TextField()
    payload_sha256 = models.CharField(max_length=64)
    source = models.CharField(max_length=16, choices=EdchInboundSource.choices)
    purpose = models.CharField(max_length=64, blank=True, default="")
    sender_id = models.TextField(blank=True, default="")
    correlation = models.ForeignKey(
        EdchCorrelation,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="inbound_messages",
        db_column="edch_correlation_id",
    )
    matched_correlation_id = models.TextField(null=True, blank=True)
    byte_length = models.IntegerField(default=0)
    body = models.TextField()
    duplicate_of = models.ForeignKey(
        "self",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="duplicates",
    )
    downloaded_at = models.DateTimeField(null=True, blank=True)
    processed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "edch_inbound_message"
        constraints = [
            models.UniqueConstraint(
                fields=["tenant", "message_id"],
                name="uniq_edch_inbound_tenant_message_id",
            ),
        ]
        indexes = [
            models.Index(fields=["tenant", "payload_sha256"]),
            models.Index(fields=["tenant", "matched_correlation_id"]),
            models.Index(fields=["tenant", "source"]),
        ]

    def __repr__(self) -> str:
        return (
            f"EdchInboundMessage(id={self.pk!r}, message_id={self.message_id!r}, "
            f"source={self.source!r}, purpose={self.purpose!r}, "
            f"byte_length={self.byte_length}, "
            f"matched_correlation_id={self.matched_correlation_id!r})"
        )
