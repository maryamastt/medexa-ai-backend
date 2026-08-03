from django.conf import settings
from django.db import models

from apps.accounts.models import Organization, TimeStampedModel
from apps.agents.models import AgentRun
from apps.claims.models import Claim, Payer


class Denial(TimeStampedModel):
    """Denial Recovery inbox / ranking cards."""

    class Status(models.TextChoices):
        OPEN = "open", "Open"
        IN_APPEAL = "in_appeal", "In Appeal"
        WON = "won", "Won"
        LOST = "lost", "Lost"
        WRITTEN_OFF = "written_off", "Written Off"

    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="denials"
    )
    claim = models.ForeignKey(Claim, on_delete=models.CASCADE, related_name="denials")
    payer = models.ForeignKey(Payer, on_delete=models.PROTECT, related_name="denials")
    denial_number = models.CharField(max_length=64, unique=True)  # APL-…
    denial_code = models.CharField(max_length=64, blank=True)
    denial_reason = models.TextField(blank=True)
    amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    currency = models.CharField(max_length=8, default="AED")
    status = models.CharField(max_length=32, choices=Status.choices, default=Status.OPEN)
    urgency_score = models.FloatField(default=0.0)
    value_score = models.FloatField(default=0.0)
    winnability_score = models.FloatField(default=0.0)
    priority_score = models.FloatField(default=0.0)
    dhic_deadline_at = models.DateTimeField(null=True, blank=True)
    assigned_to = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="assigned_denials",
    )

    class Meta:
        db_table = "denials"

    def __str__(self):
        return self.denial_number


class Appeal(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "Draft"
        SUBMITTED = "submitted", "Submitted"
        WON = "won", "Won"
        LOST = "lost", "Lost"
        WITHDRAWN = "withdrawn", "Withdrawn"

    denial = models.ForeignKey(Denial, on_delete=models.CASCADE, related_name="appeals")
    agent_run = models.ForeignKey(
        AgentRun,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="appeals",
    )
    appeal_number = models.CharField(max_length=64, unique=True)
    status = models.CharField(max_length=32, choices=Status.choices, default=Status.DRAFT)
    draft_letter = models.TextField(blank=True)
    submitted_at = models.DateTimeField(null=True, blank=True)
    outcome_notes = models.TextField(blank=True)
    recovered_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)

    class Meta:
        db_table = "appeals"


class Complaint(TimeStampedModel):
    """DHIC / payer complaints track under denial-recovery."""

    class Status(models.TextChoices):
        OPEN = "open", "Open"
        SUBMITTED = "submitted", "Submitted"
        CLOSED = "closed", "Closed"

    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="complaints"
    )
    claim = models.ForeignKey(
        Claim, on_delete=models.CASCADE, null=True, blank=True, related_name="complaints"
    )
    denial = models.ForeignKey(
        Denial, on_delete=models.CASCADE, null=True, blank=True, related_name="complaints"
    )
    complaint_number = models.CharField(max_length=64, unique=True)
    status = models.CharField(max_length=32, choices=Status.choices, default=Status.OPEN)
    subject = models.CharField(max_length=255)
    body = models.TextField(blank=True)
    deadline_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "complaints"
