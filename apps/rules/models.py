from django.conf import settings
from django.db import models

from apps.accounts.models import Organization, TimeStampedModel
from apps.claims.models import Payer


class Rule(TimeStampedModel):
    """Knowledge rule: layer (rule_type) × workflow step (which agent)."""

    class RuleType(models.TextChoices):
        MEDEXA = "MEDEXA", "Medexa"
        REGULATORY = "REGULATORY", "Regulatory"

    class WorkflowStep(models.TextChoices):
        ELIGIBILITY = "eligibility", "Eligibility"
        PREAUTH = "preauth", "Pre-Authorization"
        SUBMISSION = "submission", "Claim Submission"
        RECONCILIATION = "reconciliation", "Reconciliation"
        DENIAL = "denial", "Denial"

    class CodeSystem(models.TextChoices):
        ICD10 = "ICD10", "ICD-10"
        CPT = "CPT", "CPT"
        HCPCS = "HCPCS", "HCPCS"

    class Action(models.TextChoices):
        BLOCK = "BLOCK", "Block"
        FLAG = "FLAG", "Flag"
        WARN = "WARN", "Warn"

    class Severity(models.TextChoices):
        CRITICAL = "CRITICAL", "Critical"
        HIGH = "HIGH", "High"
        MEDIUM = "MEDIUM", "Medium"
        LOW = "LOW", "Low"

    class Source(models.TextChoices):
        MANUAL = "manual", "Manual"
        ECLAIMLINK = "eClaimLink", "eClaimLink"
        DIVERGENCE = "divergence", "Divergence"

    class Status(models.TextChoices):
        PENDING = "pending", "Pending"  # learned: awaiting activate/decline/modify
        ACTIVE = "active", "Active"
        REPLACED = "replaced", "Replaced"
        RETIRED = "retired", "Retired"
        DECLINED = "declined", "Declined"  # learned: human declined

    rule_id = models.BigAutoField(primary_key=True)
    organization = models.ForeignKey(
        Organization,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="rules",
    )
    # Not globally unique: history rows share rule_code; one live row (effective_to null).
    rule_code = models.CharField(max_length=64, db_index=True)
    name = models.CharField(max_length=255)
    rule_type = models.CharField(max_length=32, choices=RuleType.choices)
    workflow_step = models.CharField(
        max_length=32,
        choices=WorkflowStep.choices,
        null=True,
        blank=True,
    )
    payer = models.ForeignKey(
        Payer,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="rules",
    )
    code_system = models.CharField(
        max_length=16,
        choices=CodeSystem.choices,
        blank=True,
        default="",
    )
    code = models.CharField(max_length=32, null=True, blank=True)
    condition_json = models.JSONField(default=dict)
    action = models.CharField(
        max_length=16, choices=Action.choices, default=Action.FLAG
    )
    severity = models.CharField(
        max_length=16, choices=Severity.choices, default=Severity.MEDIUM
    )
    source = models.CharField(
        max_length=32, choices=Source.choices, default=Source.MANUAL
    )
    status = models.CharField(
        max_length=16, choices=Status.choices, default=Status.ACTIVE
    )
    # null effective_to = currently live version
    effective_from = models.DateField(null=True, blank=True)
    effective_to = models.DateField(null=True, blank=True)
    is_active = models.BooleanField(default=True)
    # Learned-rule provenance + support
    scenario_key = models.CharField(max_length=255, blank=True, default="", db_index=True)
    support_count = models.PositiveIntegerField(default=0)
    source_divergence = models.ForeignKey(
        "agents.Divergence",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="triggered_learned_rules",
    )
    superseded_by = models.ForeignKey(
        "self",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="supersedes",
    )
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_rules",
    )

    class Meta:
        db_table = "rules"
        constraints = [
            models.UniqueConstraint(
                fields=["rule_code"],
                condition=models.Q(effective_to__isnull=True),
                name="uniq_live_rule_code",
            )
        ]

    def __str__(self):
        return f"{self.rule_code}: {self.name} [{self.status}]"


class RuleCitation(TimeStampedModel):
    """
    Per agent-run evaluation record for Claim Room.
    One row per rule evaluated on a run (PASS or FAIL + detail).
    """

    class Result(models.TextChoices):
        PASS = "PASS", "Pass"
        FAIL = "FAIL", "Fail"

    citation_id = models.BigAutoField(primary_key=True)
    agent_run = models.ForeignKey(
        "agents.AgentRun",
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="rule_citations",
    )
    rule = models.ForeignKey(
        Rule,
        on_delete=models.CASCADE,
        related_name="run_citations",
    )
    result = models.CharField(
        max_length=8, choices=Result.choices, blank=True, default=""
    )
    detail = models.TextField(blank=True, default="")
    title = models.CharField(max_length=255, blank=True, default="")
    reference = models.CharField(max_length=255, blank=True, default="")
    url = models.URLField(blank=True, default="")
    excerpt = models.TextField(blank=True, default="")

    class Meta:
        db_table = "rule_citations"
        ordering = ["-created_at", "citation_id"]
        indexes = [
            models.Index(fields=["agent_run", "result"]),
            models.Index(fields=["rule"]),
        ]

    def __str__(self):
        return f"Citation {self.citation_id}: {self.rule_id} {self.result or self.title}"
