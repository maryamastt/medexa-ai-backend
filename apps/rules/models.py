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

    rule_id = models.BigAutoField(primary_key=True)
    organization = models.ForeignKey(
        Organization,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="rules",
    )
    rule_code = models.CharField(max_length=64, unique=True)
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
    effective_from = models.DateField(null=True, blank=True)
    effective_to = models.DateField(null=True, blank=True)
    is_active = models.BooleanField(default=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_rules",
    )

    class Meta:
        db_table = "rules"

    def __str__(self):
        return f"{self.rule_code}: {self.name}"


class RuleCitation(TimeStampedModel):
    rule = models.ForeignKey(Rule, on_delete=models.CASCADE, related_name="citations")
    title = models.CharField(max_length=255)
    reference = models.CharField(max_length=255, blank=True, default="")
    url = models.URLField(blank=True, default="")
    excerpt = models.TextField(blank=True, default="")

    class Meta:
        db_table = "rule_citations"
