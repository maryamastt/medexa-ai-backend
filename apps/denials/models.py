from django.conf import settings
from django.db import models

from apps.accounts.models import Organization, TimeStampedModel
from apps.agents.models import AgentRun
from apps.claims.models import Claim, Payer


class Denial(TimeStampedModel):
    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="denials"
    )
    claim = models.ForeignKey(Claim, on_delete=models.CASCADE, related_name="denials")
    payer = models.ForeignKey(Payer, on_delete=models.PROTECT, related_name="denials")
    denial_number = models.CharField(max_length=64, unique=True)
    denial_code = models.CharField(max_length=64, blank=True, default="")
    denial_reason = models.TextField(blank=True, default="")
    amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    currency = models.CharField(max_length=8, default="AED")
    status = models.CharField(max_length=32, default="open")
    urgency_score = models.FloatField(null=True, blank=True)
    value_score = models.FloatField(null=True, blank=True)
    winnability_score = models.FloatField(null=True, blank=True)
    priority_score = models.FloatField(null=True, blank=True)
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
    denial = models.ForeignKey(Denial, on_delete=models.CASCADE, related_name="appeals")
    agent_run = models.ForeignKey(
        AgentRun,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="appeals",
    )
    appeal_number = models.CharField(max_length=64, unique=True)
    status = models.CharField(max_length=32, default="draft")
    draft_letter = models.TextField(blank=True, default="")
    submitted_at = models.DateTimeField(null=True, blank=True)
    outcome_notes = models.TextField(blank=True, default="")
    recovered_amount = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )

    class Meta:
        db_table = "appeals"


class Complaint(TimeStampedModel):
    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="complaints"
    )
    claim = models.ForeignKey(
        Claim, on_delete=models.SET_NULL, null=True, blank=True, related_name="complaints"
    )
    denial = models.ForeignKey(
        Denial, on_delete=models.SET_NULL, null=True, blank=True, related_name="complaints"
    )
    complaint_number = models.CharField(max_length=64, unique=True)
    status = models.CharField(max_length=32, default="open")
    subject = models.CharField(max_length=255)
    body = models.TextField(blank=True, default="")
    deadline_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "complaints"
