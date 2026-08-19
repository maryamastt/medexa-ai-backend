"""
Patients, Coverage, Case workflow, Payer intelligence, Inpatient — finalDatabaseStruct.txt
§3.3.2, §3.3.3 (diagnosis/service_line/supporting_doc), §3.3.4, §3.3.12, §3.3.13.
"""
from __future__ import annotations

import uuid

from django.conf import settings
from django.core.validators import MaxValueValidator, MinValueValidator
from django.db import models
from django.utils import timezone

from apps.common.encryption import decrypt, encrypt, hash_value
from apps.common.enums import *  # noqa: F403
from apps.common.fields import CIEmailField
from apps.common.models import SoftDeleteModel, TenantScopedModel, TimestampedModel


# ---------------------------------------------------------------------------
# §3.3.13 Reference dictionaries (global, no tenant_id) — structure only, not
# seeded with code data in this pass.
# ---------------------------------------------------------------------------


class DictCpt(models.Model):
    """CPT / DHA-service activity code dictionary. Global."""

    code = models.TextField(primary_key=True)
    description = models.TextField()
    group_name = models.TextField(null=True, blank=True)
    active = models.BooleanField(default=True)
    # LLD §3.3.18 p63 — time-based billing metadata (data-driven, not hard-coded).
    time_unit_minutes = models.IntegerField(null=True, blank=True)
    time_minimum_minutes = models.IntegerField(null=True, blank=True)

    class Meta:
        db_table = "dict_cpt"

    def __str__(self):
        return self.code


class DictIcd10cm(models.Model):
    """ICD-10-CM diagnosis code dictionary. Global."""

    code = models.TextField(primary_key=True)
    description = models.TextField()
    active = models.BooleanField(default=True)

    class Meta:
        db_table = "dict_icd10cm"

    def __str__(self):
        return self.code


class DictDdc(models.Model):
    """DHA Diagnosis/Denial Data Codes dictionary. Global."""

    code = models.TextField(primary_key=True)
    description = models.TextField()
    active = models.BooleanField(default=True)

    class Meta:
        db_table = "dict_ddc"

    def __str__(self):
        return self.code


class DictIrdrg(models.Model):
    """IR-DRG code dictionary. Global."""

    code = models.TextField(primary_key=True)
    description = models.TextField()
    kind = models.TextField(null=True, blank=True)
    active = models.BooleanField(default=True)

    class Meta:
        db_table = "dict_irdrg"

    def __str__(self):
        return self.code


class DenialCode(models.Model):
    """DHA denial-reason code dictionary. Global. Group J compliant."""

    code = models.TextField(primary_key=True)
    description = models.TextField()
    family = models.CharField(max_length=8, choices=DenialFamily.choices, db_column="root_cause_family")
    evidence_category = models.CharField(max_length=100, null=True, blank=True)
    fwa_flag = models.BooleanField(default=False)
    payer_specific_note = models.TextField(null=True, blank=True)
    effective_from = models.DateField(null=True, blank=True)
    effective_to = models.DateField(null=True, blank=True)
    imported_at = models.DateTimeField(default=timezone.now)

    class Meta:
        db_table = "denial_code"
        indexes = [models.Index(fields=["family"])]

    def __str__(self):
        return self.code


class RefBenefitPackage(models.Model):
    """LLD §3.9.4 Benefit Packages — global reference for coverage.package_name."""

    code = models.TextField(primary_key=True)
    description = models.TextField()
    active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "ref_benefit_package"

    def __str__(self):
        return self.code


class RefObservationCode(models.Model):
    """LLD §3.9.4 Observation Values — global reference for activity_observation.code."""

    code = models.TextField(primary_key=True)
    description = models.TextField()
    value_type = models.TextField(null=True, blank=True)
    active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        db_table = "ref_observation_code"

    def __str__(self):
        return self.code


# ---------------------------------------------------------------------------
# §3.3.13 Payer Intelligence (global + tenant-scoped)
# ---------------------------------------------------------------------------


class Payer(SoftDeleteModel):
    """Insurer in the eClaimLink registry. Global (no tenant)."""

    payer_code = models.TextField(unique=True)
    name = models.TextField()
    license = models.TextField(null=True, blank=True)
    type = models.CharField(
        max_length=32, choices=PayerType.choices, default=PayerType.INSURANCE
    )
    active = models.BooleanField(default=True)

    class Meta:
        db_table = "payer"

    def __str__(self):
        return f"{self.payer_code} — {self.name}"

    @property
    def code(self):
        return self.payer_code


class Tpa(SoftDeleteModel):
    """Third-Party Administrator channel. Global (no tenant)."""

    tpa_code = models.TextField(unique=True)
    name = models.TextField()
    active = models.BooleanField(default=True)

    class Meta:
        db_table = "tpa"

    def __str__(self):
        return f"{self.tpa_code} — {self.name}"


class PayerPlaybook(TenantScopedModel):
    """Per-payer intelligence container (one per payer, per tenant)."""

    payer = models.ForeignKey(
        Payer, on_delete=models.CASCADE, related_name="playbooks"
    )
    summary = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "payer_playbook"
        constraints = [
            models.UniqueConstraint(
                fields=["tenant", "payer"], name="uniq_payer_playbook_tenant_payer"
            )
        ]


class PayerInsight(TenantScopedModel):
    """Single learned fact about a payer."""

    payer = models.ForeignKey(
        Payer, on_delete=models.CASCADE, related_name="insights"
    )
    playbook = models.ForeignKey(
        PayerPlaybook,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="insights",
    )
    text = models.TextField()
    kind = models.CharField(max_length=32, choices=PayerInsightKind.choices)
    learned_from = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "payer_insight"


class PayerStats(models.Model):
    """Rolled-up per-payer performance for a period (no soft-delete)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="payer_stats",
        db_column="tenant_id",
    )
    payer = models.ForeignKey(
        Payer, on_delete=models.CASCADE, related_name="stats"
    )
    period = models.TextField()
    approval_rate = models.DecimalField(
        max_digits=5, decimal_places=2, null=True, blank=True
    )
    denial_rate = models.DecimalField(
        max_digits=5, decimal_places=2, null=True, blank=True
    )
    avg_turnaround_mins = models.IntegerField(null=True, blank=True)
    computed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "payer_stats"
        constraints = [
            models.UniqueConstraint(
                fields=["tenant", "payer", "period"],
                name="uniq_payer_stats_tenant_payer_period",
            )
        ]


# ---------------------------------------------------------------------------
# §3.3.2 Patients & Coverage
# ---------------------------------------------------------------------------


class Patient(TenantScopedModel):
    """Patient/member — PHI identifiers envelope-encrypted."""

    emirates_id_enc = models.BinaryField()
    emirates_id_hash = models.TextField()
    mrn = models.TextField(null=True, blank=True)
    full_name_enc = models.BinaryField()
    date_of_birth = models.DateField(null=True, blank=True)
    gender = models.CharField(
        max_length=32, choices=Gender.choices, null=True, blank=True
    )
    nationality = models.TextField(null=True, blank=True)
    contact_phone_enc = models.BinaryField(null=True, blank=True)
    contact_email = CIEmailField(null=True, blank=True)
    # LLD §3.9.3 Person.Register demographics
    passport_number_enc = models.BinaryField(null=True, blank=True)
    city = models.TextField(null=True, blank=True)
    fhir_patient_id = models.TextField(null=True, blank=True)
    source = models.CharField(
        max_length=32, choices=PatientSource.choices, default=PatientSource.SCRIBE
    )

    class Meta:
        db_table = "patient"
        constraints = [
            models.UniqueConstraint(
                fields=["tenant", "emirates_id_hash"],
                name="uniq_patient_tenant_emirates_id_hash",
            )
        ]
        indexes = [
            models.Index(fields=["tenant", "mrn"], name="idx_patient_tenant_mrn"),
        ]

    def set_emirates_id(self, plain: str) -> None:
        self.emirates_id_enc = encrypt(plain)
        self.emirates_id_hash = hash_value(plain)

    def get_emirates_id(self) -> str | None:
        try:
            return decrypt(self.emirates_id_enc)
        except ValueError:
            return None

    def set_full_name(self, plain: str) -> None:
        self.full_name_enc = encrypt(plain)

    def get_full_name(self) -> str | None:
        try:
            return decrypt(self.full_name_enc)
        except ValueError:
            return None

    def set_passport_number(self, plain: str | None) -> None:
        self.passport_number_enc = encrypt(plain) if plain else None

    def get_passport_number(self) -> str | None:
        try:
            return decrypt(self.passport_number_enc)
        except ValueError:
            return None

    def set_contact_phone(self, plain: str | None) -> None:
        self.contact_phone_enc = encrypt(plain) if plain else None

    def get_contact_phone(self) -> str | None:
        try:
            return decrypt(self.contact_phone_enc)
        except ValueError:
            return None

    def __str__(self):
        return f"Patient {self.mrn or self.pk}"


class Coverage(TenantScopedModel):
    """Patient insurance coverage with a payer."""

    patient = models.ForeignKey(
        Patient, on_delete=models.CASCADE, related_name="coverages"
    )
    payer = models.ForeignKey(
        Payer, on_delete=models.PROTECT, related_name="coverages"
    )
    tpa = models.ForeignKey(
        Tpa,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="coverages",
    )
    member_id_enc = models.BinaryField()
    member_id_hash = models.TextField()
    policy_number_enc = models.BinaryField(null=True, blank=True)
    plan_name = models.TextField(null=True, blank=True)
    coverage_type = models.TextField(null=True, blank=True)
    network_status = models.CharField(
        max_length=32,
        choices=NetworkStatus.choices,
        default=NetworkStatus.UNKNOWN,
    )
    effective_from = models.DateField(null=True, blank=True)
    effective_to = models.DateField(null=True, blank=True)
    deductible_aed = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    deductible_remaining_aed = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    referral_required = models.BooleanField(null=True, blank=True)
    status = models.CharField(
        max_length=32,
        choices=CoverageStatus.choices,
        default=CoverageStatus.UNKNOWN,
    )
    fhir_coverage_id = models.TextField(null=True, blank=True)
    # LLD §3.9.3 Person.Register.Member
    contract = models.TextField(null=True, blank=True)
    package_name = models.ForeignKey(
        RefBenefitPackage,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        db_column="package_name",
        to_field="code",
        related_name="coverages",
    )
    policy_start_date = models.DateField(null=True, blank=True)
    renewal_date = models.DateField(null=True, blank=True)
    expiry_date = models.DateField(null=True, blank=True)
    gross_premium_aed = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    policy_holder = models.TextField(null=True, blank=True)
    company_id = models.TextField(null=True, blank=True)
    relation = models.TextField(null=True, blank=True)
    relation_to = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "coverage"
        constraints = [
            models.UniqueConstraint(
                fields=["tenant", "payer", "member_id_hash"],
                name="uniq_coverage_tenant_payer_member_hash",
            )
        ]

    def set_member_id(self, plain: str) -> None:
        self.member_id_enc = encrypt(plain)
        self.member_id_hash = hash_value(plain)

    def get_member_id(self) -> str | None:
        return decrypt(self.member_id_enc)

    def set_policy_number(self, plain: str | None) -> None:
        self.policy_number_enc = encrypt(plain) if plain else None

    def get_policy_number(self) -> str | None:
        return decrypt(self.policy_number_enc)


# ---------------------------------------------------------------------------
# §3.3.4 Cases / Claims workflow
# ---------------------------------------------------------------------------


class Case(TenantScopedModel):
    """Outpatient claim work-item — central aggregate."""

    case_ref = models.TextField()
    patient = models.ForeignKey(
        Patient, on_delete=models.PROTECT, related_name="cases"
    )
    coverage = models.ForeignKey(
        Coverage, on_delete=models.PROTECT, related_name="cases"
    )
    encounter = models.ForeignKey(
        "encounters.Encounter",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="linked_cases",
    )
    visit = models.ForeignKey(
        "encounters.Visit",
        on_delete=models.PROTECT,
        related_name="cases",
        db_column="visit_id",
    )
    consultation_note = models.ForeignKey(
        "encounters.ConsultationNote",
        on_delete=models.PROTECT,
        related_name="finalized_cases",
        db_column="consultation_note_id",
    )
    payer = models.ForeignKey(
        Payer, on_delete=models.PROTECT, related_name="cases"
    )
    service_summary = models.TextField()
    workflow_step = models.CharField(
        max_length=32,
        choices=WorkflowStep.choices,
        default=WorkflowStep.ELIGIBILITY,
    )
    risk_level = models.CharField(max_length=32, choices=RiskLevel.choices)
    readiness_score = models.IntegerField(
        validators=[MinValueValidator(0), MaxValueValidator(100)]
    )
    agent_decision = models.CharField(
        max_length=32, choices=AgentDecisionValue.choices
    )
    agent_explanation = models.TextField()
    rule_cited = models.ForeignKey(
        "rules.Rule",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        db_column="rule_cited",
        related_name="cases_cited",
    )
    sla_minutes_remaining = models.IntegerField()
    near_breach = models.BooleanField(default=False)
    shadow_mode = models.BooleanField(default=False)
    review_status = models.CharField(
        max_length=32,
        choices=ReviewStatus.choices,
        default=ReviewStatus.PENDING,
    )
    submission_status = models.CharField(
        max_length=32,
        choices=SubmissionStatus.choices,
        default=SubmissionStatus.NOT_READY,
    )
    decision_status = models.CharField(
        max_length=32,
        choices=DecisionStatus.choices,
        default=DecisionStatus.PENDING,
    )
    billing_status = models.CharField(
        max_length=32,
        choices=BillingStatus.choices,
        default=BillingStatus.NOT_STARTED,
    )
    payment_status = models.CharField(
        max_length=32,
        choices=PaymentStatus.choices,
        default=PaymentStatus.NOT_DUE,
    )
    status = models.CharField(
        max_length=32, choices=CaseStatus.choices, default=CaseStatus.PENDING
    )
    override_reason = models.JSONField(null=True, blank=True)
    eligibility_reference = models.TextField(blank=True, default="")

    class Meta:
        db_table = "case"
        constraints = [
            models.UniqueConstraint(
                fields=["tenant", "case_ref"], name="uniq_case_tenant_case_ref"
            ),
            models.CheckConstraint(
                condition=models.Q(readiness_score__gte=0, readiness_score__lte=100),
                name="chk_case_readiness_score_0_100",
            ),
        ]
        indexes = [
            models.Index(fields=["tenant", "patient"]),
            models.Index(fields=["tenant", "workflow_step", "review_status"]),
            models.Index(fields=["tenant", "near_breach"]),
        ]

    def __str__(self):
        return self.case_ref

    @property
    def claim_number(self):
        return self.case_ref

    @property
    def organization(self):
        return self.tenant

    @property
    def organization_id(self):
        return self.tenant_id


# Temporary back-compat alias.
Claim = Case


class CaseStatusHistory(models.Model):
    """Append-only ledger of status-axis changes (no updated_at / deleted_at)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="case_status_histories",
        db_column="tenant_id",
    )
    case = models.ForeignKey(
        Case, on_delete=models.CASCADE, related_name="status_history"
    )
    field_changed = models.CharField(
        max_length=32, choices=CaseStatusField.choices
    )
    from_value = models.TextField(null=True, blank=True)
    to_value = models.TextField()
    actor = models.TextField()
    reason_category = models.ForeignKey(
        "rules.ResolutionCategory",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        db_column="reason_category",
        to_field="key",
        related_name="case_status_history",
    )
    reason_notes = models.TextField(null=True, blank=True)
    changed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "case_status_history"
        indexes = [
            models.Index(fields=["tenant", "case", "changed_at"]),
        ]


ClaimStatusHistory = CaseStatusHistory


# ---------------------------------------------------------------------------
# §3.3.3 Diagnosis, ServiceLine, SupportingDoc
# ---------------------------------------------------------------------------


class Diagnosis(TenantScopedModel):
    case = models.ForeignKey(
        Case, on_delete=models.CASCADE, related_name="diagnoses"
    )
    encounter = models.ForeignKey(
        "encounters.Encounter",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="diagnoses",
    )
    code = models.ForeignKey(
        DictIcd10cm,
        on_delete=models.PROTECT,
        db_column="code",
        to_field="code",
        related_name="diagnoses",
    )
    description = models.TextField()
    type = models.CharField(max_length=32, choices=DiagnosisType.choices)
    is_primary = models.BooleanField(default=False)
    ordinal = models.IntegerField()

    class Meta:
        db_table = "diagnosis"
        constraints = [
            models.UniqueConstraint(
                fields=["case", "ordinal"], name="uniq_diagnosis_case_ordinal"
            ),
            models.UniqueConstraint(
                fields=["case"],
                condition=models.Q(is_primary=True),
                name="uniq_diagnosis_one_primary_per_case",
            ),
        ]
        indexes = [
            models.Index(fields=["tenant", "code"]),
        ]


class ServiceLine(TenantScopedModel):
    case = models.ForeignKey(
        Case, on_delete=models.CASCADE, related_name="service_lines"
    )
    # Reconciliation-agent design addendum (not in finalDatabaseStruct.txt §3.3.3):
    # the eClaim Activity.ID stamped at claim build so remit_line can correlate
    # WP-79 ERA lines back to the submitted activity (WP-80). No XML/DHPO adapter
    # exists yet, so it's assigned sequentially per case at creation (see save()).
    activity_id = models.TextField(blank=True)
    code = models.ForeignKey(
        DictCpt,
        on_delete=models.PROTECT,
        db_column="code",
        to_field="code",
        related_name="service_lines",
    )
    code_system = models.CharField(
        max_length=32,
        choices=ActivityCodeSystem.choices,
        default=ActivityCodeSystem.CPT,
    )
    description = models.TextField()
    quantity = models.DecimalField(max_digits=10, decimal_places=2, default=1)
    modifier = models.TextField(null=True, blank=True)
    net_aed = models.DecimalField(max_digits=12, decimal_places=2)
    clinician_id = models.TextField()
    diagnosis_refs = models.JSONField(default=list, blank=True)
    auth_required = models.BooleanField(default=False)
    auth_decision = models.CharField(
        max_length=32,
        choices=DecisionStatus.choices,
        default=DecisionStatus.PENDING,
    )
    doc_ready = models.BooleanField(default=False)
    requested_amount_aed = models.DecimalField(max_digits=12, decimal_places=2)
    approved_amount_aed = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    # LLD §3.9.3 Activity.PriorAuthorizationID
    prior_authorization_id = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "service_line"
        constraints = [
            models.UniqueConstraint(
                fields=["case", "activity_id"],
                name="uniq_service_line_case_activity_id",
            ),
        ]
        indexes = [
            models.Index(fields=["tenant", "case"]),
            models.Index(fields=["code"]),
        ]

    def save(self, *args, **kwargs):
        if not self.activity_id:
            self.activity_id = str(
                ServiceLine.objects.filter(case_id=self.case_id).count() + 1
            )
        super().save(*args, **kwargs)


ClaimLine = ServiceLine


class SupportingDoc(TenantScopedModel):
    case = models.ForeignKey(
        Case, on_delete=models.CASCADE, related_name="supporting_docs"
    )
    filename = models.TextField()
    kind = models.TextField()
    state = models.CharField(
        max_length=32,
        choices=DocumentState.choices,
        default=DocumentState.PROVIDED,
    )
    s3_key = models.TextField(null=True, blank=True)
    mime_type = models.TextField(null=True, blank=True)
    uploaded_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "supporting_doc"


class Referral(TenantScopedModel):
    """LLD §3.9.2 Electronic.Referral — schema support for activity_observation.referral_id."""

    patient = models.ForeignKey(
        Patient, on_delete=models.PROTECT, related_name="referrals"
    )
    referral_ref = models.TextField()
    referral_type = models.TextField()
    payer = models.ForeignKey(
        Payer,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="referrals",
    )
    start_at = models.DateTimeField(null=True, blank=True)
    end_at = models.DateTimeField(null=True, blank=True)
    clinician_id = models.TextField(null=True, blank=True)
    specialty_code = models.TextField(null=True, blank=True)
    previous_referral_ref = models.TextField(null=True, blank=True)
    diagnosis_code = models.ForeignKey(
        DictIcd10cm,
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        db_column="diagnosis_code",
        to_field="code",
        related_name="referrals",
    )
    fhir_servicerequest_id = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "referral"
        indexes = [
            models.Index(fields=["tenant", "patient"]),
        ]


class ActivityObservation(models.Model):
    """LLD §3.9.2 Observation on claim/prior/referral activities."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="activity_observations",
        db_column="tenant_id",
    )
    service_line = models.ForeignKey(
        ServiceLine,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="observations",
        db_column="service_line_id",
    )
    referral = models.ForeignKey(
        Referral,
        on_delete=models.CASCADE,
        null=True,
        blank=True,
        related_name="observations",
        db_column="referral_id",
    )
    obs_type = models.TextField()
    code = models.ForeignKey(
        RefObservationCode,
        on_delete=models.PROTECT,
        db_column="code",
        to_field="code",
        related_name="observations",
    )
    value = models.TextField(null=True, blank=True)
    value_type = models.TextField(null=True, blank=True)
    file_s3_key = models.TextField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "activity_observation"
        constraints = [
            models.CheckConstraint(
                condition=(
                    models.Q(service_line_id__isnull=False)
                    | models.Q(referral_id__isnull=False)
                ),
                name="chk_activity_observation_owner",
            ),
        ]
        indexes = [
            models.Index(fields=["tenant", "service_line"]),
            models.Index(fields=["referral"]),
        ]


# ---------------------------------------------------------------------------
# §3.3.12 Inpatient
# ---------------------------------------------------------------------------


class DrgPricing(SoftDeleteModel):
    """IR-DRG weight / base-rate reference. Global."""

    irdrg_code = models.TextField(unique=True)
    description = models.TextField()
    base_price_aed = models.DecimalField(max_digits=12, decimal_places=2)
    relative_weight = models.DecimalField(max_digits=6, decimal_places=3)
    avg_los_days = models.IntegerField(null=True, blank=True)

    class Meta:
        db_table = "drg_pricing"

    def __str__(self):
        return self.irdrg_code


class Stay(TenantScopedModel):
    """Inpatient admission work-item."""

    patient = models.ForeignKey(
        Patient, on_delete=models.PROTECT, related_name="stays"
    )
    coverage = models.ForeignKey(
        Coverage, on_delete=models.PROTECT, related_name="stays"
    )
    payer = models.TextField()
    admission_type = models.CharField(
        max_length=32, choices=AdmissionType.choices
    )
    ward_type = models.CharField(max_length=32, choices=WardType.choices)
    status = models.CharField(
        max_length=32,
        choices=StayStatus.choices,
        default=StayStatus.PENDING_ADMISSION_AUTH,
    )
    risk_level = models.CharField(max_length=32, choices=RiskLevel.choices)
    readiness_score = models.IntegerField(
        validators=[MinValueValidator(0), MaxValueValidator(100)]
    )
    drg_code = models.ForeignKey(
        "DrgPricing",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        db_column="drg_code",
        to_field="irdrg_code",
        related_name="stays",
    )
    drg_price_aed = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    los_days = models.IntegerField(null=True, blank=True)
    admitted_at = models.DateTimeField(null=True, blank=True)
    discharged_at = models.DateTimeField(null=True, blank=True)
    agent_decision = models.CharField(
        max_length=32, choices=StayDecision.choices
    )
    review_status = models.CharField(
        max_length=32,
        choices=ReviewStatus.choices,
        default=ReviewStatus.PENDING,
    )
    submission_status = models.CharField(
        max_length=32,
        choices=SubmissionStatus.choices,
        default=SubmissionStatus.NOT_READY,
    )
    payer_decision = models.CharField(
        max_length=32,
        choices=DecisionStatus.choices,
        default=DecisionStatus.PENDING,
    )
    claim_adjudication = models.CharField(
        max_length=32,
        choices=DecisionStatus.choices,
        default=DecisionStatus.PENDING,
    )

    class Meta:
        db_table = "stay"
        constraints = [
            models.CheckConstraint(
                condition=models.Q(readiness_score__gte=0, readiness_score__lte=100),
                name="chk_stay_readiness_score_0_100",
            ),
        ]
        indexes = [
            models.Index(fields=["tenant", "status"]),
            models.Index(fields=["tenant", "patient"]),
            models.Index(fields=["payer"]),
        ]


class AdmissionInfo(TimestampedModel):
    """Clinical admission detail for a stay (1:1)."""

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="admission_infos",
        db_column="tenant_id",
    )
    stay = models.OneToOneField(
        Stay, on_delete=models.CASCADE, related_name="admission_info"
    )
    admission_type = models.CharField(
        max_length=32, choices=AdmissionType.choices
    )
    ward_type = models.CharField(max_length=32, choices=WardType.choices)
    admitting_diagnosis = models.TextField()
    room_number = models.TextField(null=True, blank=True)
    expected_los_days = models.IntegerField()
    attending_clinician_id = models.TextField()
    admission_date = models.DateTimeField()

    class Meta:
        db_table = "admission_info"


class ConcurrentReview(TimestampedModel):
    """Recurring continued-stay re-authorization checkpoint (0..n per stay)."""

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="concurrent_reviews",
        db_column="tenant_id",
    )
    stay = models.ForeignKey(
        Stay, on_delete=models.CASCADE, related_name="concurrent_reviews"
    )
    sequence = models.IntegerField()
    due_date = models.DateField()
    preparation_status = models.CharField(
        max_length=32,
        choices=ReviewPreparationStatus.choices,
        default=ReviewPreparationStatus.DRAFT,
    )
    status = models.CharField(
        max_length=32,
        choices=ConcurrentReviewStatus.choices,
        default=ConcurrentReviewStatus.DUE,
    )
    submission_status = models.CharField(
        max_length=32,
        choices=SubmissionStatus.choices,
        default=SubmissionStatus.NOT_READY,
    )
    decision = models.CharField(
        max_length=32,
        choices=StayDecision.choices,
        null=True,
        blank=True,
    )
    payer_decision = models.CharField(
        max_length=32,
        choices=DecisionStatus.choices,
        default=DecisionStatus.PENDING,
    )
    medical_necessity = models.TextField(null=True, blank=True)
    continued_stay_justification = models.TextField()
    days_requested = models.IntegerField()
    days_approved = models.IntegerField(null=True, blank=True)
    submitted_at = models.DateTimeField(null=True, blank=True)
    reviewed_at = models.DateTimeField(null=True, blank=True)
    reviewer = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="concurrent_reviews",
    )

    class Meta:
        db_table = "concurrent_review"
        constraints = [
            models.UniqueConstraint(
                fields=["stay", "sequence"],
                name="uniq_concurrent_review_stay_sequence",
            )
        ]


class DischargeSummary(TimestampedModel):
    """Discharge record for a stay (1:1)."""

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="discharge_summaries",
        db_column="tenant_id",
    )
    stay = models.OneToOneField(
        Stay, on_delete=models.CASCADE, related_name="discharge_summary"
    )
    discharge_diagnosis = models.TextField()
    disposition = models.CharField(
        max_length=32, choices=DischargeDisposition.choices
    )
    drg_code = models.ForeignKey(
        "DrgPricing",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        db_column="drg_code",
        to_field="irdrg_code",
        related_name="discharge_summaries",
    )
    actual_los_days = models.IntegerField()
    summary_text = models.TextField(null=True, blank=True)
    recorded_at = models.DateTimeField()
    recorded_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="discharge_summaries",
        db_column="recorded_by",
    )

    class Meta:
        db_table = "discharge_summary"


class StayCoverage(TimestampedModel):
    """Coverage snapshot displayed for a stay (1:1)."""

    tenant = models.ForeignKey(
        "accounts.Tenant",
        on_delete=models.CASCADE,
        related_name="stay_coverages",
        db_column="tenant_id",
    )
    stay = models.OneToOneField(
        Stay, on_delete=models.CASCADE, related_name="stay_coverage"
    )
    member_id_enc = models.BinaryField()
    policy_number_enc = models.BinaryField(null=True, blank=True)
    plan_name = models.TextField(null=True, blank=True)
    coverage_type = models.TextField(null=True, blank=True)
    network_status = models.CharField(
        max_length=32,
        choices=NetworkStatus.choices,
        default=NetworkStatus.UNKNOWN,
    )

    class Meta:
        db_table = "stay_coverage"

    def set_member_id(self, plain: str) -> None:
        self.member_id_enc = encrypt(plain)

    def get_member_id(self) -> str | None:
        return decrypt(self.member_id_enc)

    def set_policy_number(self, plain: str | None) -> None:
        self.policy_number_enc = encrypt(plain) if plain else None

    def get_policy_number(self) -> str | None:
        return decrypt(self.policy_number_enc)
