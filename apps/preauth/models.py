from django.db import models

from apps.accounts.models import TimeStampedModel
from apps.agents.models import AgentRun
from apps.claims.models import Claim


class PreAuthRequest(TimeStampedModel):
    class Result(models.TextChoices):
        REQUIRED = "pre_auth_required", "Pre-Auth Required"
        NOT_REQUIRED = "pre_auth_not_required", "Pre-Auth Not Required"
        NEEDS_REVIEW = "needs_review", "Needs Review"

    claim = models.ForeignKey(
        Claim, on_delete=models.CASCADE, related_name="preauth_requests"
    )
    agent_run = models.OneToOneField(
        AgentRun,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="preauth_request",
    )
    result = models.CharField(max_length=32, choices=Result.choices)
    confidence_score = models.FloatField(default=0.0)
    approval_likelihood = models.FloatField(null=True, blank=True)
    required_documents = models.JSONField(default=list, blank=True)
    risk_flags = models.JSONField(default=list, blank=True)
    # Legacy denormalized IDs — writers leave empty; API derives from RuleCitation.
    cited_rule_ids = models.JSONField(
        default=list,
        blank=True,
        help_text="Deprecated storage; rule results live on RuleCitation for the agent_run.",
    )
    explanation = models.TextField(blank=True, default="")
    external_ref = models.CharField(max_length=128, blank=True, default="")
    dhpo_status = models.CharField(max_length=64, blank=True, default="")
    nphies_status = models.CharField(max_length=64, blank=True, default="")
    checked_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "preauth_requests"
