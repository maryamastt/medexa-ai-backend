from django.conf import settings
from django.db import models

from apps.accounts.models import Facility, Organization, TimeStampedModel


class Payer(TimeStampedModel):
    """Insurance company (Daman, ENAYA, Sukoon, NEXTCARE, Neuron)."""

    code = models.CharField(max_length=64, unique=True)
    name = models.CharField(max_length=255)
    country = models.CharField(max_length=64, default="AE")
    logo_url = models.URLField(blank=True)
    default_sla_minutes = models.PositiveIntegerField(default=240)
    contact_email = models.EmailField(blank=True)
    # Cached intelligence for /payers cards (refresh from analytics)
    claims_last_7d = models.PositiveIntegerField(default=0)
    approval_rate = models.FloatField(default=0.0)
    denial_rate = models.FloatField(default=0.0)
    inpatient_share = models.FloatField(default=0.0)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "payers"

    def __str__(self):
        return self.name


class PayerPlaybookItem(TimeStampedModel):
    """Learned bullets on /payers playbook cards."""

    payer = models.ForeignKey(Payer, on_delete=models.CASCADE, related_name="playbook_items")
    text = models.CharField(max_length=512)
    sort_order = models.PositiveIntegerField(default=0)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "payer_playbook_items"
        ordering = ["sort_order", "id"]


class SlaPolicy(TimeStampedModel):
    """SLA minutes used for inbox / home strip countdowns."""

    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="sla_policies"
    )
    payer = models.ForeignKey(
        Payer, on_delete=models.CASCADE, null=True, blank=True, related_name="sla_policies"
    )
    workflow_step = models.CharField(max_length=64)  # eligibility|preauth|review|submission…
    sla_minutes = models.PositiveIntegerField(default=240)
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "sla_policies"
        unique_together = ("organization", "payer", "workflow_step")


class Patient(TimeStampedModel):
    """ALP-67 — demographics for UAE payer matching + ijaza patient strip."""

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
    gender = models.CharField(max_length=32, blank=True)
    emirates_id = models.CharField(
        max_length=64,
        blank=True,
        db_index=True,
        help_text="Required before claim generation (UAE payer demographic matching).",
    )
    phone = models.CharField(max_length=32, blank=True)
    email = models.EmailField(blank=True)
    nationality = models.CharField(max_length=64, blank=True)
    preferred_language = models.CharField(max_length=32, blank=True, default="en")
    is_active = models.BooleanField(default=True)

    class Meta:
        db_table = "patients"
        unique_together = ("organization", "mrn")
        indexes = [
            models.Index(fields=["organization", "emirates_id"]),
        ]

    def __str__(self):
        return f"{self.first_name} {self.last_name} ({self.mrn})"

    @property
    def full_name(self):
        return f"{self.first_name} {self.last_name}".strip()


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
    policy_number = models.CharField(max_length=128, blank=True)
    plan_name = models.CharField(max_length=255, blank=True)
    network = models.CharField(max_length=128, blank=True)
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
    """ALP-69 — claim header. Status transitions only via ClaimStatusService."""

    class Status(models.TextChoices):
        # Ticket ALP-69 / ALP-71 lifecycle (lowercase_snake in DB)
        READY_FOR_ELIGIBILITY = "ready_for_eligibility", "Ready for Eligibility"
        ELIGIBILITY_FAILED = "eligibility_failed", "Eligibility Failed"
        ELIGIBILITY_PENDING = "eligibility_pending", "Eligibility Pending"
        ELIGIBILITY_DONE = "eligibility_done", "Eligibility Done"
        READY_FOR_PREAUTH = "ready_for_preauth", "Ready for Pre-Auth"
        PREAUTH_PENDING = "preauth_pending", "Pre-Auth Pending"
        PREAUTH_DONE = "preauth_done", "Pre-Auth Done"
        PENDING_HUMAN_REVIEW = "pending_human_review", "Pending Human Review"
        UNDER_REVIEW = "under_review", "Under Review"
        APPROVED = "approved", "Approved"
        OVERRIDDEN = "overridden", "Overridden"
        ESCALATED = "escalated", "Escalated"
        SUBMITTED = "submitted", "Submitted"
        SUBMISSION_FAILED = "submission_failed", "Submission Failed"
        ADJUDICATED = "adjudicated", "Adjudicated"
        RECONCILED = "reconciled", "Reconciled"
        UNDERPAID = "underpaid", "Underpaid"
        APPEAL_SUBMITTED = "appeal_submitted", "Appeal Submitted"
        APPEAL_WON = "appeal_won", "Appeal Won"
        APPEAL_LOST = "appeal_lost", "Appeal Lost"

    class ClaimType(models.TextChoices):
        OUTPATIENT = "outpatient", "Outpatient"
        INPATIENT = "inpatient", "Inpatient"

    class PipelineStage(models.TextChoices):
        INTAKE = "intake", "Intake"
        AI_AGENT = "ai_agent", "AI Agent"
        HUMAN_REVIEW = "human_review", "Human Review"
        SUBMISSION = "submission", "Submission"
        PAYER = "payer", "Payer"
        SETTLED = "settled", "Settled"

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
        max_length=32,
        choices=Status.choices,
        default=Status.READY_FOR_ELIGIBILITY,
        db_index=True,
    )
    # Ticket "agent_stage" — kept separate from status for Journey / monitor UI
    agent_stage = models.CharField(max_length=64, blank=True, default="eligibility")
    pipeline_stage = models.CharField(
        max_length=32, choices=PipelineStage.choices, default=PipelineStage.AI_AGENT
    )
    journey_percent = models.PositiveSmallIntegerField(default=0)
    service_date = models.DateField(null=True, blank=True)
    procedure_summary = models.CharField(max_length=512, blank=True)
    sla_due_at = models.DateTimeField(null=True, blank=True)
    assigned_to = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="assigned_claims",
    )
    # Claim detail / AI board cards
    agent_recommendation = models.CharField(max_length=128, blank=True)
    recommendation_score = models.FloatField(null=True, blank=True)
    governing_rule_code = models.CharField(max_length=64, blank=True)
    data_completeness_score = models.PositiveSmallIntegerField(default=0)
    payment_likelihood = models.FloatField(null=True, blank=True)
    denial_likelihood = models.FloatField(null=True, blank=True)
    avg_payer_response_minutes = models.PositiveIntegerField(null=True, blank=True)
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
        indexes = [
            models.Index(fields=["organization", "status"]),
            models.Index(fields=["sla_due_at"]),
        ]

    def __str__(self):
        return self.claim_number


# Historical query aliases not in Status.choices (ALP-69). Skip names already
# on Status — TextChoices forbids reassignment.
for _name, _value in (
    ("DRAFT", "draft"),
    ("CODES_ATTESTED", "codes_attested"),
    ("REJECTED", "rejected"),
    ("SETTLED", "settled"),
    ("DENIED", "denied"),
):
    if not hasattr(Claim.Status, _name):
        setattr(Claim.Status, _name, _value)


class ClaimLine(TimeStampedModel):
    """ALP-70 — one procedure/coding row per claim."""

    class LineStatus(models.TextChoices):
        OPEN = "open", "Open"
        MATCHED = "matched", "Matched"
        UNDERPAID = "underpaid", "Underpaid"
        UNMATCHED = "unmatched", "Unmatched"

    claim = models.ForeignKey(Claim, on_delete=models.CASCADE, related_name="lines")
    line_number = models.PositiveIntegerField()
    cpt_code = models.CharField(max_length=32, blank=True)
    modifier = models.CharField(max_length=16, blank=True)
    icd10_code = models.CharField(max_length=32, blank=True)
    icd_codes = models.JSONField(default=list, blank=True)
    description = models.CharField(max_length=512, blank=True)
    units = models.DecimalField(max_digits=10, decimal_places=2, default=1)
    unit_price = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    billed_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    paid_amount = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    variance = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    line_status = models.CharField(
        max_length=32, choices=LineStatus.choices, default=LineStatus.OPEN
    )
    denial_code = models.CharField(max_length=64, blank=True)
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

    def recalculate_variance(self):
        self.variance = (self.billed_amount or 0) - (self.paid_amount or 0)
        return self.variance


class ClaimStatusHistory(TimeStampedModel):
    """Journey tab + pipeline timeline."""

    claim = models.ForeignKey(
        Claim, on_delete=models.CASCADE, related_name="status_history"
    )
    from_status = models.CharField(max_length=32, blank=True)
    to_status = models.CharField(max_length=32)
    from_stage = models.CharField(max_length=32, blank=True)
    to_stage = models.CharField(max_length=32, blank=True)
    changed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="claim_status_changes",
    )
    reason = models.TextField(blank=True)
    source = models.CharField(max_length=64, default="system")

    class Meta:
        db_table = "claim_status_history"
        ordering = ["-created_at"]


class ClaimMissingInfoItem(TimeStampedModel):
    """Claim detail missing-info checklist."""

    class Status(models.TextChoices):
        OPEN = "open", "Open"
        REQUESTED = "requested", "Requested from clinician"
        UPLOADED = "uploaded", "Uploaded"
        UNAVAILABLE = "unavailable", "Marked unavailable"
        RESOLVED = "resolved", "Resolved"

    claim = models.ForeignKey(
        Claim, on_delete=models.CASCADE, related_name="missing_info_items"
    )
    label = models.CharField(max_length=255)
    status = models.CharField(max_length=32, choices=Status.choices, default=Status.OPEN)
    points_if_resolved = models.PositiveSmallIntegerField(default=0)
    notes = models.TextField(blank=True)
    resolved_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "claim_missing_info_items"


class ClaimComment(TimeStampedModel):
    """Comments tab on claim detail."""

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
        ordering = ["-created_at"]


class InboxItem(TimeStampedModel):
    """Unified `/inbox` rows: CLAIM / STAY / DENIAL / DIVERGENCE."""

    class ItemType(models.TextChoices):
        CLAIM = "claim", "Claim"
        STAY = "stay", "Stay"
        DENIAL = "denial", "Denial"
        DIVERGENCE = "divergence", "Divergence"
        PREAUTH_REVIEW = "preauth_review", "Pre-Auth Review"
        ELIGIBILITY_REVIEW = "eligibility_review", "Eligibility Review"

    class Priority(models.TextChoices):
        LOW = "low", "Low"
        NORMAL = "normal", "Normal"
        HIGH = "high", "High"
        URGENT = "urgent", "Urgent"
        CRITICAL = "critical", "Critical"

    class Status(models.TextChoices):
        OPEN = "open", "Open"
        IN_PROGRESS = "in_progress", "In Progress"
        DONE = "done", "Done"
        CLOSED = "closed", "Closed"
        DISMISSED = "dismissed", "Dismissed"

    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="inbox_items"
    )
    item_type = models.CharField(max_length=32, choices=ItemType.choices)
    title = models.CharField(max_length=255)
    subtitle = models.CharField(max_length=255, blank=True)
    claim = models.ForeignKey(
        Claim, on_delete=models.CASCADE, null=True, blank=True, related_name="inbox_items"
    )
    stay = models.ForeignKey(
        "claims.Stay",
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="inbox_items",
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
    agent_recommendation = models.CharField(max_length=128, blank=True)
    priority = models.CharField(
        max_length=16, choices=Priority.choices, default=Priority.NORMAL
    )
    status = models.CharField(max_length=32, choices=Status.choices, default=Status.OPEN)
    sla_due_at = models.DateTimeField(null=True, blank=True)
    assigned_to = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="inbox_items",
    )
    tab_key = models.CharField(
        max_length=64,
        blank=True,
        help_text="my_work|urgent_sla|missing_info|escalated|op_auth|ip_review|denials|divergences",
    )

    class Meta:
        db_table = "inbox_items"
        ordering = ["sla_due_at", "-created_at"]


class Stay(TimeStampedModel):
    """Inpatient stay cards on `/inpatient` and inbox STAY rows."""

    class Status(models.TextChoices):
        ACTIVE = "active", "Active"
        CONCURRENT_REVIEW = "concurrent_review", "Concurrent Review"
        DISCHARGED = "discharged", "Discharged"
        AWAITING_CODING = "awaiting_coding", "Awaiting Coding"
        CLOSED = "closed", "Closed"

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
    status = models.CharField(max_length=32, choices=Status.choices, default=Status.ACTIVE)
    admitted_at = models.DateTimeField(null=True, blank=True)
    discharged_at = models.DateTimeField(null=True, blank=True)
    day_of_stay = models.PositiveIntegerField(default=1)
    expected_los_days = models.PositiveIntegerField(null=True, blank=True)
    admission_auth_status = models.CharField(max_length=64, blank=True)
    concurrent_review_status = models.CharField(max_length=64, blank=True)
    los_variance_days = models.IntegerField(default=0)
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

    def __str__(self):
        return self.stay_number
