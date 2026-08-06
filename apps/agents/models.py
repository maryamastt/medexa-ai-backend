from django.conf import settings
from django.db import models

from apps.accounts.models import TimeStampedModel
from apps.claims.models import Claim, Payer


class Agent(TimeStampedModel):
    class AgentType(models.TextChoices):
        ELIGIBILITY = "eligibility", "Eligibility"
        PREAUTH = "preauth", "Pre-Authorization"
        SUBMISSION = "submission", "Claim Submission"
        RECONCILIATION = "reconciliation", "Reconciliation"
        DENIAL_APPEAL = "denial_appeal", "Denial Appeal"

    agent_type = models.CharField(max_length=32, choices=AgentType.choices, unique=True)
    name = models.CharField(max_length=128)
    version = models.CharField(max_length=32, default="1.0.0")
    region = models.CharField(max_length=64, default="me-central-1")
    is_active = models.BooleanField(default=True)
    # /agents monitor cards (cached telemetry)
    requests_per_min = models.FloatField(default=0.0)
    error_rate = models.FloatField(default=0.0)
    latency_ms = models.PositiveIntegerField(default=0)
    uptime_percent = models.FloatField(default=100.0)
    human_agreement_rate = models.FloatField(default=0.0)
    escalation_rate = models.FloatField(default=0.0)
    decisions_count = models.PositiveIntegerField(default=0)

    class Meta:
        db_table = "agents"

    def __str__(self):
        return f"{self.name} v{self.version}"


class AgentRun(TimeStampedModel):
    class Mode(models.TextChoices):
        SHADOW = "shadow", "Shadow"
        ASSIST = "assist", "Assist"
        AUTONOMOUS = "autonomous", "Autonomous"

    class Status(models.TextChoices):
        PENDING = "pending", "Pending"
        RUNNING = "running", "Running"
        COMPLETED = "completed", "Completed"
        FAILED = "failed", "Failed"

    claim = models.ForeignKey(Claim, on_delete=models.CASCADE, related_name="agent_runs")
    agent = models.ForeignKey(Agent, on_delete=models.PROTECT, related_name="runs")
    mode = models.CharField(max_length=32, choices=Mode.choices, default=Mode.SHADOW)
    status = models.CharField(
        max_length=32, choices=Status.choices, default=Status.PENDING
    )
    started_at = models.DateTimeField(null=True, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    llm_prompt_used = models.TextField(blank=True)
    llm_response_raw = models.TextField(blank=True)
    error_message = models.TextField(blank=True)

    class Meta:
        db_table = "agent_runs"


class AgentDecision(TimeStampedModel):
    class Decision(models.TextChoices):
        ELIGIBLE = "eligible", "Eligible"
        NOT_ELIGIBLE = "not_eligible", "Not Eligible"
        PREAUTH_REQUIRED = "pre_auth_required", "Pre-Auth Required"
        PREAUTH_NOT_REQUIRED = "pre_auth_not_required", "Pre-Auth Not Required"
        NEEDS_REVIEW = "needs_review", "Needs Review"
        APPROVE = "approve", "Approve"
        DENY = "deny", "Deny"
        SUBMIT = "submit", "Submit"
        HOLD = "hold", "Hold"
        FULL_PAYMENT = "full_payment", "Full Payment"
        PARTIAL_PAYMENT = "partial_payment", "Partial Payment"
        DENIED_LINE = "denied_line", "Denied Line"
        CONTRACTUAL_WRITE_OFF = "contractual_write_off", "Contractual Write-Off"
        UNMATCHED = "unmatched", "Unmatched Remittance"

    agent_run = models.OneToOneField(
        AgentRun, on_delete=models.CASCADE, related_name="decision"
    )
    decision = models.CharField(max_length=64, choices=Decision.choices)
    confidence_score = models.FloatField(default=0.0)
    reasoning_text = models.TextField(blank=True)
    missing_info = models.JSONField(default=list, blank=True)
    recommended_action = models.TextField(blank=True)
    risk_flags = models.JSONField(default=list, blank=True)
    approval_likelihood = models.FloatField(null=True, blank=True)
    governing_rule_code = models.CharField(max_length=64, blank=True)
    cited_rules = models.ManyToManyField(
        "rules.Rule",
        blank=True,
        related_name="decisions",
        db_table="agent_decision_rules",
        help_text="Deprecated storage; rule PASS/FAIL lives on RuleCitation for the agent_run.",
    )
    cited_chunks = models.ManyToManyField(
        "rag.EmbeddingChunk",
        blank=True,
        related_name="decisions",
        db_table="agent_decision_chunks",
    )

    class Meta:
        db_table = "agent_decisions"


class HumanReview(TimeStampedModel):
    class Decision(models.TextChoices):
        ACCEPT = "accept", "Accept"
        OVERRIDE = "override", "Override"
        ESCALATE = "escalate", "Escalate"
        REJECT = "reject", "Reject"

    class CorrectionCategory(models.TextChoices):
        WRONG_RULE = "wrong_rule", "Wrong Rule"
        WRONG_CONFIDENCE = "wrong_confidence", "Wrong Confidence"
        MISSING_DOC = "missing_doc", "Missing Document"
        PAYER_POLICY = "payer_policy", "Payer Policy"
        OTHER = "other", "Other"

    claim = models.ForeignKey(
        Claim, on_delete=models.CASCADE, related_name="human_reviews"
    )
    agent_decision = models.ForeignKey(
        AgentDecision, on_delete=models.CASCADE, related_name="human_reviews"
    )
    reviewer = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="reviews"
    )
    decision = models.CharField(max_length=32, choices=Decision.choices)
    override_reason = models.TextField(blank=True)
    correction_category = models.CharField(
        max_length=64, choices=CorrectionCategory.choices, blank=True
    )
    comments = models.TextField(blank=True)
    time_spent_seconds = models.PositiveIntegerField(null=True, blank=True)
    reviewed_at = models.DateTimeField(auto_now_add=True)
    payer_outcome = models.CharField(max_length=64, blank=True)
    payer_denial_code = models.CharField(max_length=64, blank=True)
    payer_response_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "human_reviews"


class Divergence(TimeStampedModel):
    class Resolution(models.TextChoices):
        AGENT_CORRECT = "agent_correct", "Agent Correct"
        HUMAN_CORRECT = "human_correct", "Human Correct"
        BOTH_PARTIAL = "both_partially_correct", "Both Partially Correct"
        UNCLEAR = "unclear", "Unclear"

    class Status(models.TextChoices):
        OPEN = "open", "Open"
        RESOLVED = "resolved", "Resolved"
        LEARNED_RULE_CREATED = "learned_rule_created", "Learned Rule Created"
        REJECTED = "rejected", "Rejected"

    claim = models.ForeignKey(
        Claim, on_delete=models.CASCADE, related_name="divergences"
    )
    agent_decision = models.ForeignKey(
        AgentDecision, on_delete=models.CASCADE, related_name="divergences"
    )
    human_review = models.ForeignKey(
        HumanReview, on_delete=models.CASCADE, related_name="divergences"
    )
    workflow_step = models.CharField(max_length=64, blank=True)
    service_summary = models.CharField(max_length=255, blank=True)
    scenario_key = models.CharField(max_length=255, blank=True, default="", db_index=True)
    resolution = models.CharField(
        max_length=64, choices=Resolution.choices, blank=True
    )
    status = models.CharField(
        max_length=64, choices=Status.choices, default=Status.OPEN
    )
    learned_rule_candidate = models.JSONField(default=dict, blank=True)
    learned_rule = models.ForeignKey(
        "rules.Rule",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="supporting_divergences",
    )
    resolved_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="resolved_divergences",
    )
    resolved_at = models.DateTimeField(null=True, blank=True)
    notes = models.TextField(blank=True)

    class Meta:
        db_table = "divergences"


class TrustGraduation(TimeStampedModel):
    class Mode(models.TextChoices):
        SHADOW = "shadow", "Shadow"
        ASSIST = "assist", "Assist"
        AUTONOMOUS = "autonomous", "Autonomous"

    agent = models.ForeignKey(
        Agent, on_delete=models.CASCADE, related_name="trust_rows"
    )
    payer = models.ForeignKey(
        Payer, on_delete=models.CASCADE, related_name="trust_rows"
    )
    mode = models.CharField(max_length=32, choices=Mode.choices, default=Mode.SHADOW)
    accuracy_rate = models.FloatField(default=0.0)
    case_count = models.PositiveIntegerField(default=0)
    graduated_at = models.DateTimeField(null=True, blank=True)
    revoked_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "trust_graduations"
        unique_together = ("agent", "payer")
