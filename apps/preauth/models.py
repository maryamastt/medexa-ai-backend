from django.db import models

from apps.accounts.models import TimeStampedModel
from apps.agents.models import AgentRun
from apps.claims.models import Claim, Payer


class PriorAuthPolicy(TimeStampedModel):
    """CPT + payer gate for whether pre-auth assessment is needed."""

    class PreAuthRequired(models.TextChoices):
        REQUIRED = "required", "Required"
        NOT_REQUIRED = "not_required", "Not Required"
        CONDITIONAL = "conditional", "Conditional"
        ENABLE_TO_DETERMINE = "enable_to_determine", "Enable To Determine"

    payer = models.ForeignKey(
        Payer,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="prior_auth_policies",
    )
    cpt_code = models.CharField(max_length=32, db_index=True)
    pre_auth_required = models.CharField(
        max_length=32,
        choices=PreAuthRequired.choices,
        verbose_name="Pre-Auth Required",
    )
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "prior_auth_policies"
        constraints = [
            models.UniqueConstraint(
                fields=["payer", "cpt_code"],
                condition=models.Q(payer__isnull=False),
                name="uniq_prior_auth_policy_payer_cpt",
            ),
            models.UniqueConstraint(
                fields=["cpt_code"],
                condition=models.Q(payer__isnull=True),
                name="uniq_prior_auth_policy_global_cpt",
            ),
        ]

    def __str__(self):
        payer = self.payer_id or "global"
        return f"{payer}:{self.cpt_code}={self.pre_auth_required}"


class PreAuthRequest(TimeStampedModel):
    class Result(models.TextChoices):
        REQUIRED = "pre_auth_required", "Pre-Auth Required"
        NOT_REQUIRED = "pre_auth_not_required", "Pre-Auth Not Required"
        NEEDS_REVIEW = "needs_review", "Needs Review"

    class AggregateAction(models.TextChoices):
        APPROVE = "APPROVE", "Approve"
        FLAG = "FLAG", "Flag"
        BLOCK = "BLOCK", "Block"

    class AuthStatus(models.TextChoices):
        NOT_SUBMITTED = "not_submitted", "Not Submitted"
        PENDING = "pending", "Pending"
        ACKNOWLEDGED = "acknowledged", "Acknowledged"
        APPROVED = "approved", "Approved"
        DENIED = "denied", "Denied"
        PARTIAL = "partial", "Partial"

    class SubmissionChannel(models.TextChoices):
        STUB = "stub", "Stub"
        MANUAL = "manual", "Manual"

    class ExternalStatus(models.TextChoices):
        NOT_STARTED = "not_started", "Not Started"
        PENDING = "pending", "Pending"
        APPROVED = "approved", "Approved"
        DENIED = "denied", "Denied"
        PARTIAL = "partial", "Partial"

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
    policy_pre_auth_required = models.CharField(
        max_length=32,
        blank=True,
        default="",
        help_text="Snapshot of PriorAuthPolicy resolution for this run.",
    )
    aggregate_action = models.CharField(
        max_length=16,
        choices=AggregateAction.choices,
        blank=True,
        default="",
    )
    confidence_score = models.FloatField(default=0.0)
    approval_likelihood = models.FloatField(null=True, blank=True)
    score_factors = models.JSONField(default=list, blank=True)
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
    auth_status = models.CharField(
        max_length=32,
        choices=AuthStatus.choices,
        default=AuthStatus.NOT_SUBMITTED,
    )
    auth_id = models.CharField(max_length=128, blank=True, default="")
    auth_effective_from = models.DateField(null=True, blank=True)
    auth_effective_to = models.DateField(null=True, blank=True)
    authorized_units = models.DecimalField(
        max_digits=10, decimal_places=2, null=True, blank=True
    )
    submission_channel = models.CharField(
        max_length=16,
        choices=SubmissionChannel.choices,
        blank=True,
        default="",
    )
    dhpo_status = models.CharField(max_length=64, blank=True, default="")
    nphies_status = models.CharField(max_length=64, blank=True, default="")
    checked_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "preauth_requests"
