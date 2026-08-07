from django.conf import settings
from django.db import models

from apps.accounts.models import Organization, TimeStampedModel
from apps.agents.models import AgentDecision, AgentRun
from apps.claims.models import Claim, ClaimLine, Payer


class Remittance(TimeStampedModel):
    """Payer remittance / ERA header for reconciliation."""

    class Status(models.TextChoices):
        UNMATCHED = "unmatched", "Unmatched"
        MATCHED = "matched", "Matched"
        SHORT_PAID = "short_paid", "Short Paid"
        UNDERPAID = "underpaid", "Underpaid"
        OVERPAID = "overpaid", "Overpaid"

    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="remittances"
    )
    payer = models.ForeignKey(Payer, on_delete=models.PROTECT, related_name="remittances")
    claim = models.ForeignKey(
        Claim, on_delete=models.SET_NULL, null=True, blank=True, related_name="remittances"
    )
    claim_ref = models.CharField(
        max_length=64,
        blank=True,
        default="",
        db_index=True,
        help_text="Payer/claim reference used to match before claim FK is set.",
    )
    remittance_number = models.CharField(max_length=64, unique=True)
    status = models.CharField(
        max_length=32, choices=Status.choices, default=Status.UNMATCHED
    )
    billed_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    paid_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    variance_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    currency = models.CharField(max_length=8, default="AED")
    paid_at = models.DateField(null=True, blank=True)
    posted_at = models.DateTimeField(
        null=True,
        blank=True,
        help_text="When payment or write-off was posted to the ledger.",
    )
    notes = models.TextField(blank=True)
    agent_run = models.ForeignKey(
        AgentRun,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="remittances",
    )

    class Meta:
        db_table = "remittances"

    def __str__(self):
        return self.remittance_number


class RemittanceLine(TimeStampedModel):
    """One CPT / service line on a remittance."""

    class LineStatus(models.TextChoices):
        OPEN = "open", "Open"
        MATCHED = "matched", "Matched"
        UNDERPAID = "underpaid", "Underpaid"
        DENIED = "denied", "Denied"
        UNMATCHED = "unmatched", "Unmatched"
        OVERPAID = "overpaid", "Overpaid"

    class InferredReason(models.TextChoices):
        FULL_PAYMENT = "full_payment", "Full Payment"
        CONTRACTUAL_WRITE_OFF = "contractual_write_off", "Contractual Write-Off"
        GENUINE_UNDERPAYMENT = "genuine_underpayment", "Genuine Underpayment"
        PAYER_ERROR = "payer_error", "Payer Error"
        DENIED = "denied", "Denied"
        AMBIGUOUS = "ambiguous", "Ambiguous"
        UNMATCHED_LINE = "unmatched_line", "Unmatched Line"

    remittance = models.ForeignKey(
        Remittance, on_delete=models.CASCADE, related_name="lines"
    )
    claim_line = models.ForeignKey(
        ClaimLine,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="remittance_lines",
    )
    line_number = models.PositiveIntegerField(default=1)
    cpt_code = models.CharField(max_length=32, blank=True, default="")
    billed_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    paid_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    variance = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    denial_code = models.CharField(max_length=64, blank=True, default="")
    adjustment_reason = models.CharField(max_length=128, blank=True, default="")
    inferred_reason = models.CharField(
        max_length=32, choices=InferredReason.choices, blank=True, default=""
    )
    line_status = models.CharField(
        max_length=32, choices=LineStatus.choices, default=LineStatus.OPEN
    )

    class Meta:
        db_table = "remittance_lines"
        ordering = ["line_number", "id"]
        unique_together = ("remittance", "line_number")


class LedgerEntry(TimeStampedModel):
    """Posted payment or accepted contractual write-off for a claim/line."""

    class EntryType(models.TextChoices):
        PAYMENT = "payment", "Payment"
        CONTRACTUAL_WRITE_OFF = "contractual_write_off", "Contractual Write-Off"
        ADJUSTMENT = "adjustment", "Adjustment"

    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="ledger_entries"
    )
    claim = models.ForeignKey(Claim, on_delete=models.CASCADE, related_name="ledger_entries")
    claim_line = models.ForeignKey(
        ClaimLine,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="ledger_entries",
    )
    remittance = models.ForeignKey(
        Remittance,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="ledger_entries",
    )
    amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    entry_type = models.CharField(max_length=32, choices=EntryType.choices)
    recorded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="ledger_entries",
    )
    note = models.TextField(blank=True, default="")

    class Meta:
        db_table = "ledger_entries"
        ordering = ["-created_at"]


class ReconciliationReview(TimeStampedModel):
    """Human variance decision on a remittance / claim (FE VarianceCase)."""

    class VarianceReason(models.TextChoices):
        CONTRACTUAL_WRITE_OFF = "contractual_write_off", "Contractual Write-Off"
        GENUINE_UNDERPAYMENT = "genuine_underpayment", "Genuine Underpayment"
        PAYER_ERROR = "payer_error", "Payer Error"

    class CaseStatus(models.TextChoices):
        INVESTIGATING = "investigating", "Investigating"
        RECOVERED = "recovered", "Recovered"
        WRITTEN_OFF = "written_off", "Written off"

    claim = models.ForeignKey(
        Claim, on_delete=models.CASCADE, related_name="reconciliation_reviews"
    )
    remittance = models.ForeignKey(
        Remittance,
        on_delete=models.CASCADE,
        related_name="reviews",
    )
    agent_decision = models.ForeignKey(
        AgentDecision,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="reconciliation_reviews",
    )
    reviewer = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="reconciliation_reviews",
    )
    variance_reason = models.CharField(max_length=32, choices=VarianceReason.choices)
    reasoning = models.TextField(blank=True, default="")
    agreed_with_agent = models.BooleanField(default=True)
    owner_name = models.CharField(max_length=255, blank=True, default="")
    due_date = models.DateField(null=True, blank=True)
    case_status = models.CharField(
        max_length=32,
        choices=CaseStatus.choices,
        default=CaseStatus.INVESTIGATING,
    )
    resolved_amount = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    resolved_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "reconciliation_reviews"
        ordering = ["-created_at"]


class DenialHandoff(TimeStampedModel):
    """
    Boundary packet for a future denial agent. Reconciliation never imports
    apps.denials — it only writes this row.
    """

    class Status(models.TextChoices):
        PENDING = "pending", "Pending"
        CONSUMED = "consumed", "Consumed"
        CANCELLED = "cancelled", "Cancelled"

    claim = models.ForeignKey(
        Claim, on_delete=models.CASCADE, related_name="denial_handoffs"
    )
    reconciliation_review = models.ForeignKey(
        ReconciliationReview,
        on_delete=models.CASCADE,
        related_name="denial_handoffs",
    )
    payload = models.JSONField(default=dict, blank=True)
    status = models.CharField(
        max_length=32, choices=Status.choices, default=Status.PENDING
    )

    class Meta:
        db_table = "denial_handoffs"
        ordering = ["-created_at"]
