from django.db import models

from apps.accounts.models import TimeStampedModel
from apps.agents.models import AgentRun
from apps.claims.models import Claim


class ClaimSubmission(TimeStampedModel):
    """DHPO / eClaimLink submission lifecycle for `/submissions`."""

    class Status(models.TextChoices):
        DRAFT = "draft", "Draft"
        SCRUBBING = "scrubbing", "Scrubbing"
        READY = "ready", "Ready"
        SUBMITTED = "submitted", "Submitted"
        ACKNOWLEDGED = "acknowledged", "Acknowledged"
        REJECTED = "rejected", "Rejected"

    claim = models.ForeignKey(
        Claim, on_delete=models.CASCADE, related_name="submissions"
    )
    agent_run = models.ForeignKey(
        AgentRun,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="submissions",
    )
    status = models.CharField(max_length=32, choices=Status.choices, default=Status.DRAFT)
    scrub_report = models.JSONField(default=dict, blank=True)
    eclaim_xml = models.TextField(blank=True)
    dhpo_reference = models.CharField(max_length=128, blank=True)
    submitted_at = models.DateTimeField(null=True, blank=True)
    acknowledged_at = models.DateTimeField(null=True, blank=True)
    rejection_reason = models.TextField(blank=True)

    class Meta:
        db_table = "claim_submissions"
