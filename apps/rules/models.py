from django.conf import settings
from django.db import models

from apps.accounts.models import Organization, TimeStampedModel
from apps.claims.models import Payer


class Rule(TimeStampedModel):
    """Combined rules model used by the Claims and rules-engine APIs."""

    class RuleType(models.TextChoices):
        MEDEXA = "MEDEXA", "Medexa"
        REGULATORY = "REGULATORY", "Regulatory"
        ELIGIBILITY = "eligibility", "Eligibility"
        PREAUTH = "preauth", "Pre-Authorization"
        MEDICAL_NECESSITY = "medical_necessity", "Medical Necessity"
        DOCUMENTATION = "documentation", "Documentation"
        CODING = "coding", "Coding"
        LEARNED = "learned", "Learned"
        SUBMISSION = "submission", "Submission Scrub"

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

    class Layer(models.TextChoices):
        MEDEXA = "medexa", "Medexa"
        BRVR = "brvr", "BRVR"
        REGULATORY = "regulatory", "Regulatory"
        LEARNED = "learned", "Learned"
        PAYER = "payer", "Payer"

    class Severity(models.TextChoices):
        INFO = "info", "Info"
        WARNING = "warning", "Warning"
        ERROR = "error", "Error"
        BLOCK = "block", "Block"
        BLOCKING = "blocking", "Blocking"
        CRITICAL = "CRITICAL", "Critical"
        HIGH = "HIGH", "High"
        MEDIUM = "MEDIUM", "Medium"
        LOW = "LOW", "Low"

    class Source(models.TextChoices):
        DHA = "dha", "DHA"
        DHPO = "dhpo", "DHPO"
        PAYER = "payer", "Payer"
        HOSPITAL = "hospital", "Hospital"
        LEARNED = "learned", "Learned"
        MANUAL = "manual", "Manual"
        HAND_AUTHORED = "hand_authored", "Hand Authored"
        ECLAIMLINK = "eClaimLink", "eClaimLink"
        DIVERGENCE = "divergence", "Divergence"

    class Status(models.TextChoices):
        PENDING = "pending", "Pending"
        ACTIVE = "active", "Active"
        REPLACED = "replaced", "Replaced"
        RETIRED = "retired", "Retired"
        DECLINED = "declined", "Declined"
        DRAFT = "draft", "Draft"
        DEPRECATED = "deprecated", "Deprecated"
        REJECTED = "rejected", "Rejected"

    organization = models.ForeignKey(
        Organization,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="rules",
        help_text="Null = global/system rule",
    )
    rule_code = models.CharField(max_length=64, db_index=True)
    name = models.CharField(max_length=255)
    rule_type = models.CharField(
        max_length=32,
        choices=(("MEDEXA", "Medexa"), ("REGULATORY", "Regulatory")),
    )
    layer = models.CharField(
        max_length=32,
        choices=(
            ("medexa", "Medexa"),
            ("brvr", "BRVR"),
            ("regulatory", "Regulatory"),
            ("learned", "Learned"),
            ("payer", "Payer"),
        ),
        default=Layer.MEDEXA,
    )
    workflow_step = models.CharField(max_length=64, blank=True)
    payer = models.ForeignKey(
        Payer,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="rules",
    )
    code_system = models.CharField(max_length=16, blank=True)
    code = models.CharField(max_length=32, blank=True)
    condition_json = models.JSONField(
        default=dict,
        help_text='{"operator":"AND","conditions":[{"field":"...","op":"eq","value":...}]}',
    )
    action = models.CharField(max_length=128)
    outcome = models.CharField(max_length=64, blank=True)
    severity = models.CharField(
        max_length=16,
        choices=(
            ("info", "Info"),
            ("warning", "Warning"),
            ("error", "Error"),
            ("block", "Block"),
            ("blocking", "Blocking"),
        ),
        default=Severity.WARNING,
    )
    source = models.CharField(
        max_length=32,
        choices=(
            ("dha", "DHA"),
            ("dhpo", "DHPO"),
            ("payer", "Payer"),
            ("hospital", "Hospital"),
            ("learned", "Learned"),
            ("manual", "Manual"),
            ("hand_authored", "Hand Authored"),
        ),
        default=Source.MANUAL,
    )
    origin = models.CharField(max_length=128, blank=True)
    is_learned = models.BooleanField(default=False)
    is_active = models.BooleanField(default=True)
    status = models.CharField(
        max_length=16,
        choices=(
            ("pending", "Pending"),
            ("active", "Active"),
            ("replaced", "Replaced"),
            ("retired", "Retired"),
            ("declined", "Declined"),
        ),
        default=Status.ACTIVE,
    )
    effective_from = models.DateField(null=True, blank=True)
    effective_to = models.DateField(null=True, blank=True)
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_rules",
    )
    superseded_by = models.ForeignKey(
        "self",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="supersedes",
    )
    scenario_key = models.CharField(max_length=255, blank=True, default="", db_index=True)
    source_divergence = models.ForeignKey(
        "agents.Divergence",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="triggered_learned_rules",
    )
    support_count = models.PositiveIntegerField(default=0)

    class Meta:
        db_table = "rules"
        constraints = [
            models.UniqueConstraint(
                fields=["rule_code"],
                condition=models.Q(effective_to__isnull=True),
                name="uniq_live_rule_code",
            )
        ]

    @property
    def rule_id(self):
        """Backward-compatible alias for the historical primary-key name."""
        return self.pk

    def __str__(self):
        return f"{self.rule_code}: {self.name} [{self.status}]"


class RuleCitation(TimeStampedModel):
    """Rule result citation with optional bibliographic metadata."""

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

    @property
    def id(self):
        return self.citation_id

    def __str__(self):
        return f"Citation {self.citation_id}: {self.rule_id} {self.result or self.title}"
