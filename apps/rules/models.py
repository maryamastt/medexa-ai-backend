from django.conf import settings
from django.db import models

from apps.accounts.models import Organization, TimeStampedModel
from apps.claims.models import Payer


class Rule(TimeStampedModel):
    class RuleType(models.TextChoices):
        ELIGIBILITY = "eligibility", "Eligibility"
        PREAUTH = "preauth", "Pre-Authorization"
        MEDICAL_NECESSITY = "medical_necessity", "Medical Necessity"
        DOCUMENTATION = "documentation", "Documentation"
        CODING = "coding", "Coding"
        REGULATORY = "regulatory", "Regulatory"
        LEARNED = "learned", "Learned"
        SUBMISSION = "submission", "Submission Scrub"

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

    class Source(models.TextChoices):
        DHA = "dha", "DHA"
        DHPO = "dhpo", "DHPO"
        PAYER = "payer", "Payer"
        HOSPITAL = "hospital", "Hospital"
        LEARNED = "learned", "Learned"
        MANUAL = "manual", "Manual"
        HAND_AUTHORED = "hand_authored", "Hand Authored"

    class Status(models.TextChoices):
        DRAFT = "draft", "Draft"
        ACTIVE = "active", "Active"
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
    rule_code = models.CharField(max_length=64, unique=True)
    name = models.CharField(max_length=255)
    rule_type = models.CharField(max_length=64, choices=RuleType.choices)
    layer = models.CharField(max_length=32, choices=Layer.choices, default=Layer.MEDEXA)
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
    outcome = models.CharField(max_length=64, blank=True)  # deny|partial|approve|ambiguous
    severity = models.CharField(
        max_length=16, choices=Severity.choices, default=Severity.WARNING
    )
    source = models.CharField(max_length=32, choices=Source.choices, default=Source.MANUAL)
    origin = models.CharField(max_length=128, blank=True)  # hand_authored|divergence_CLM-…
    is_learned = models.BooleanField(default=False)
    status = models.CharField(
        max_length=32, choices=Status.choices, default=Status.DRAFT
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

    def __str__(self):
        return f"{self.rule_code}: {self.name}"

    class Meta:
        db_table = "rules"


class RuleCitation(TimeStampedModel):
    rule = models.ForeignKey(Rule, on_delete=models.CASCADE, related_name="citations")
    title = models.CharField(max_length=255)
    reference = models.CharField(max_length=255, blank=True)
    url = models.URLField(blank=True)
    excerpt = models.TextField(blank=True)

    class Meta:
        db_table = "rule_citations"
