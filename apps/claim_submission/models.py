from django.db import models

from apps.accounts.models import TimeStampedModel
from apps.agents.models import AgentRun
from apps.claims.models import Claim


class ClaimSubmission(TimeStampedModel):
    claim = models.ForeignKey(
        Claim, on_delete=models.CASCADE, related_name="submissions"
    )
    agent_run = models.ForeignKey(
        AgentRun,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="claim_submissions",
    )
    status = models.CharField(max_length=32, default="draft")
    scrub_report = models.JSONField(default=dict, blank=True)
    eclaim_xml = models.TextField(blank=True, default="")
    dhpo_reference = models.CharField(max_length=128, blank=True, default="")
    submitted_at = models.DateTimeField(null=True, blank=True)
    acknowledged_at = models.DateTimeField(null=True, blank=True)
    rejection_reason = models.TextField(blank=True, default="")

    class Meta:
        db_table = "claim_submissions"
