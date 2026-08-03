from django.conf import settings
from django.db import models

from apps.accounts.models import Facility, Organization, TimeStampedModel


class Payer(TimeStampedModel):
    code = models.CharField(max_length=64, unique=True)
    name = models.CharField(max_length=255)
    country = models.CharField(max_length=64, default="AE")
    logo_url = models.URLField(blank=True, default="")
    default_sla_minutes = models.PositiveIntegerField(default=1440)
    contact_email = models.EmailField(blank=True, default="")
    claims_last_7d = models.PositiveIntegerField(default=0)
    approval_rate = models.FloatField(null=True, blank=True)
    denial_rate = models.FloatField(null=True, blank=True)
    inpatient_share = models.FloatField(null=True, blank=True)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "payers"

    def __str__(self):
        return self.name


class PayerPlaybookItem(TimeStampedModel):
    payer = models.ForeignKey(Payer, on_delete=models.CASCADE, related_name="playbook_items")
    text = models.TextField()
    sort_order = models.PositiveIntegerField(default=0)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "payer_playbook_items"
        ordering = ["sort_order", "id"]


class SlaPolicy(TimeStampedModel):
    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="sla_policies"
    )
    payer = models.ForeignKey(
        Payer, on_delete=models.CASCADE, null=True, blank=True, related_name="sla_policies"
    )
    workflow_step = models.CharField(max_length=64)
    sla_minutes = models.PositiveIntegerField()
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "sla_policies"
        verbose_name_plural = "SLA policies"


class Patient(TimeStampedModel):
    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="patients"
    )
    facility = models.ForeignKey(
        Facility,
        on_delete=models.PROTECT,
        related_name="patients",
        null=True,
        blank=True,
    )
    mrn = models.CharField(max_length=64)
    first_name = models.CharField(max_length=128)
    last_name = models.CharField(max_length=128)
    date_of_birth = models.DateField(null=True, blank=True)
    gender = models.CharField(max_length=32, blank=True, default="")
    emirates_id = models.CharField(max_length=64, blank=True, default="")
    phone = models.CharField(max_length=64, blank=True, default="")
    nationality = models.CharField(max_length=64, blank=True, default="")
    preferred_language = models.CharField(max_length=32, blank=True, default="en")
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "patients"
        unique_together = ("organization", "mrn")

    def __str__(self):
        return f"{self.first_name} {self.last_name} ({self.mrn})"


class Coverage(TimeStampedModel):
    class Status(models.TextChoices):
        ACTIVE = "active", "Active"
        EXPIRED = "expired", "Expired"
        SUSPENDED = "suspended", "Suspended"

    patient = models.ForeignKey(
        Patient, on_delete=models.CASCADE, related_name="coverages"
    )
    payer = models.ForeignKey(Payer, on_delete=models.PROTECT, related_name="coverages")
    member_id = models.CharField(max_length=128)
    policy_number = models.CharField(max_length=128, blank=True, default="")
    plan_name = models.CharField(max_length=255, blank=True, default="")
    network = models.CharField(max_length=128, blank=True, default="")
    effective_from = models.DateField(null=True, blank=True)
    effective_to = models.DateField(null=True, blank=True)
    status = models.CharField(
        max_length=32, choices=Status.choices, default=Status.ACTIVE
    )

    class Meta:
        db_table = "coverages"

    def __str__(self):
        return f"{self.payer.code}:{self.member_id}"


class Claim(TimeStampedModel):
    class Status(models.TextChoices):
        DRAFT = "draft", "Draft"
        CODES_ATTESTED = "codes_attested", "Codes Attested"
        ELIGIBILITY_PENDING = "eligibility_pending", "Eligibility Pending"
        ELIGIBILITY_DONE = "eligibility_done", "Eligibility Done"
        PREAUTH_PENDING = "preauth_pending", "Pre-Auth Pending"
        PREAUTH_DONE = "preauth_done", "Pre-Auth Done"
        PENDING_HUMAN_REVIEW = "pending_human_review", "Pending Human Review"
        UNDER_REVIEW = "under_review", "Under Review"
        APPROVED = "approved", "Approved"
        REJECTED = "rejected", "Rejected"
        ESCALATED = "escalated", "Escalated"
        SUBMITTED = "submitted", "Submitted"
        SETTLED = "settled", "Settled"
        DENIED = "denied", "Denied"

    class ClaimType(models.TextChoices):
        OUTPATIENT = "outpatient", "Outpatient"
        INPATIENT = "inpatient", "Inpatient"

    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="claims"
    )
    facility = models.ForeignKey(
        Facility, on_delete=models.PROTECT, related_name="claims"
    )
    patient = models.ForeignKey(Patient, on_delete=models.PROTECT, related_name="claims")
    payer = models.ForeignKey(Payer, on_delete=models.PROTECT, related_name="claims")
    coverage = models.ForeignKey(
        Coverage,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="claims",
    )
    encounter = models.OneToOneField(
        "encounters.Encounter",
        on_delete=models.PROTECT,
        related_name="claim",
        null=True,
        blank=True,
    )
    claim_number = models.CharField(max_length=64, unique=True)
    claim_type = models.CharField(
        max_length=32, choices=ClaimType.choices, default=ClaimType.OUTPATIENT
    )
    status = models.CharField(
        max_length=32, choices=Status.choices, default=Status.DRAFT
    )
    pipeline_stage = models.CharField(max_length=64, blank=True, default="")
    journey_percent = models.PositiveIntegerField(default=0)
    service_date = models.DateField(null=True, blank=True)
    procedure_summary = models.CharField(max_length=512, blank=True, default="")
    sla_due_at = models.DateTimeField(null=True, blank=True)
    assigned_to = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="assigned_claims",
    )
    agent_recommendation = models.CharField(max_length=128, blank=True, default="")
    recommendation_score = models.FloatField(null=True, blank=True)
    governing_rule_code = models.CharField(max_length=64, blank=True, default="")
    data_completeness_score = models.FloatField(null=True, blank=True)
    payment_likelihood = models.FloatField(null=True, blank=True)
    denial_likelihood = models.FloatField(null=True, blank=True)
    avg_payer_response_minutes = models.FloatField(null=True, blank=True)
    risk_flags = models.JSONField(default=list, blank=True)
    improvement_levers = models.JSONField(default=list, blank=True)
    total_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    currency = models.CharField(max_length=8, default="AED")
    created_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="created_claims",
    )

    class Meta:
        db_table = "claims"

    def __str__(self):
        return self.claim_number


class ClaimLine(TimeStampedModel):
    claim = models.ForeignKey(Claim, on_delete=models.CASCADE, related_name="lines")
    line_number = models.PositiveIntegerField()
    cpt_code = models.CharField(max_length=32, blank=True, default="")
    icd_codes = models.JSONField(default=list, blank=True)
    description = models.CharField(max_length=512, blank=True, default="")
    quantity = models.DecimalField(max_digits=10, decimal_places=2, default=1)
    unit_price = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    attested_code = models.ForeignKey(
        "encounters.AttestedCode",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="claim_lines",
    )

    class Meta:
        db_table = "claim_lines"
        unique_together = ("claim", "line_number")
        ordering = ["line_number"]


class ClaimStatusHistory(TimeStampedModel):
    claim = models.ForeignKey(
        Claim, on_delete=models.CASCADE, related_name="status_history"
    )
    from_status = models.CharField(max_length=32, blank=True, default="")
    to_status = models.CharField(max_length=32)
    from_stage = models.CharField(max_length=64, blank=True, default="")
    to_stage = models.CharField(max_length=64, blank=True, default="")
    changed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="claim_status_changes",
    )
    reason = models.TextField(blank=True, default="")
    source = models.CharField(max_length=64, default="system")

    class Meta:
        db_table = "claim_status_history"
        ordering = ["-created_at"]
        verbose_name_plural = "claim status histories"


class ClaimMissingInfoItem(TimeStampedModel):
    claim = models.ForeignKey(
        Claim, on_delete=models.CASCADE, related_name="missing_info_items"
    )
    label = models.CharField(max_length=255)
    status = models.CharField(max_length=32, default="open")
    points_if_resolved = models.PositiveIntegerField(default=0)
    notes = models.TextField(blank=True, default="")
    resolved_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "claim_missing_info_items"


class ClaimComment(TimeStampedModel):
    claim = models.ForeignKey(Claim, on_delete=models.CASCADE, related_name="comments")
    author = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="claim_comments",
    )
    body = models.TextField()
    is_internal = models.BooleanField(default=True)

    class Meta:
        db_table = "claim_comments"


class Stay(TimeStampedModel):
    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="stays"
    )
    facility = models.ForeignKey(
        Facility, on_delete=models.PROTECT, related_name="stays"
    )
    patient = models.ForeignKey(Patient, on_delete=models.PROTECT, related_name="stays")
    payer = models.ForeignKey(
        Payer, on_delete=models.PROTECT, null=True, blank=True, related_name="stays"
    )
    stay_number = models.CharField(max_length=64, unique=True)
    status = models.CharField(max_length=32, default="active")
    admitted_at = models.DateTimeField(null=True, blank=True)
    discharged_at = models.DateTimeField(null=True, blank=True)
    day_of_stay = models.PositiveIntegerField(default=0)
    expected_los_days = models.PositiveIntegerField(null=True, blank=True)
    admission_auth_status = models.CharField(max_length=64, blank=True, default="")
    concurrent_review_status = models.CharField(max_length=64, blank=True, default="")
    los_variance_days = models.IntegerField(null=True, blank=True)
    assigned_to = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="assigned_stays",
    )
    sla_due_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "stays"
        verbose_name_plural = "stays"

    def __str__(self):
        return self.stay_number


class InboxItem(TimeStampedModel):
    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="inbox_items"
    )
    item_type = models.CharField(max_length=64)
    title = models.CharField(max_length=255)
    subtitle = models.CharField(max_length=255, blank=True, default="")
    claim = models.ForeignKey(
        Claim, on_delete=models.CASCADE, null=True, blank=True, related_name="inbox_items"
    )
    stay = models.ForeignKey(
        Stay, on_delete=models.CASCADE, null=True, blank=True, related_name="inbox_items"
    )
    denial = models.ForeignKey(
        "denials.Denial",
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="inbox_items",
    )
    divergence = models.ForeignKey(
        "agents.Divergence",
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="inbox_items",
    )
    payer = models.ForeignKey(
        Payer, on_delete=models.SET_NULL, null=True, blank=True, related_name="inbox_items"
    )
    agent_recommendation = models.CharField(max_length=128, blank=True, default="")
    priority = models.CharField(max_length=32, blank=True, default="normal")
    status = models.CharField(max_length=32, default="open")
    sla_due_at = models.DateTimeField(null=True, blank=True)
    assigned_to = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="inbox_assignments",
    )
    tab_key = models.CharField(max_length=64, blank=True, default="")

    class Meta:
        db_table = "inbox_items"
