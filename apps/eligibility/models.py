from django.db import models

from apps.accounts.models import TimeStampedModel
from apps.agents.models import AgentRun
from apps.claims.models import Claim, Coverage


class EligibilityCheck(TimeStampedModel):
    class Result(models.TextChoices):
        ELIGIBLE = "eligible", "Eligible"
        NOT_ELIGIBLE = "not_eligible", "Not Eligible"
        NEEDS_REVIEW = "needs_review", "Needs Review"

    claim = models.ForeignKey(
        Claim, on_delete=models.CASCADE, related_name="eligibility_checks"
    )
    coverage = models.ForeignKey(
        Coverage,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="eligibility_checks",
    )
    agent_run = models.OneToOneField(
        AgentRun,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="eligibility_check",
    )
    result = models.CharField(max_length=32, choices=Result.choices)
    confidence_score = models.FloatField(default=0.0)
    missing_information = models.JSONField(default=list, blank=True)
    cited_rule_ids = models.JSONField(default=list, blank=True)
    explanation = models.TextField(blank=True, default="")
    dhpo_reference = models.CharField(max_length=128, blank=True, default="")
    checked_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "eligibility_checks"
