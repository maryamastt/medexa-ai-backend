from django.db import models

from apps.accounts.models import Organization, TimeStampedModel
from apps.claims.models import Claim, Payer


class Remittance(TimeStampedModel):
    """Payer remittance / ERA for `/reconciliation`."""

    class Status(models.TextChoices):
        UNMATCHED = "unmatched", "Unmatched"
        MATCHED = "matched", "Matched"
        SHORT_PAID = "short_paid", "Short Paid"
        OVERPAID = "overpaid", "Overpaid"

    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="remittances"
    )
    payer = models.ForeignKey(Payer, on_delete=models.PROTECT, related_name="remittances")
    claim = models.ForeignKey(
        Claim, on_delete=models.SET_NULL, null=True, blank=True, related_name="remittances"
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
    notes = models.TextField(blank=True)

    class Meta:
        db_table = "remittances"
