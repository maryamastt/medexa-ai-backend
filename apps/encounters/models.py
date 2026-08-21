"""
Encounter & Clinical Front Door — finalDatabaseStruct.txt §3.3.3, §3.3.18.
"""
from __future__ import annotations

from django.conf import settings
from django.db import models
from django.utils import timezone

from apps.common.encryption import decrypt, encrypt, hash_value
from apps.common.enums import *  # noqa: F403
from apps.common.models import TenantScopedModel


class Encounter(TenantScopedModel):
    """Clinical encounter (the visit that generates a claim)."""

    patient = models.ForeignKey(
        "claims.Patient",
        on_delete=models.PROTECT,
        related_name="encounters",
    )
    case = models.ForeignKey(
        "claims.Case",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="encounters",
    )
    visit = models.ForeignKey(
        "encounters.Visit",
        on_delete=models.PROTECT,
        null=True,
        blank=True,
        related_name="encounters",
    )
    facility_id = models.TextField()
    clinician_id = models.TextField()
    encounter_type = models.CharField(
        max_length=32,
        choices=EncounterType.choices,
        default=EncounterType.OUTPATIENT,
    )
    start_at = models.DateTimeField()
    end_at = models.DateTimeField(null=True, blank=True)
    presenting_complaint_enc = models.BinaryField(null=True, blank=True)
    fhir_encounter_id = models.TextField(null=True, blank=True)

    class Meta:
        db_table = "encounter"

    def set_presenting_complaint(self, plain: str | None) -> None:
        self.presenting_complaint_enc = encrypt(plain) if plain else None

    def get_presenting_complaint(self) -> str | None:
        return decrypt(self.presenting_complaint_enc)

    def __str__(self):
        return f"Encounter {self.pk}"


# ---------------------------------------------------------------------------
# §3.3.18 Clinical Front Door & Documentation
# ---------------------------------------------------------------------------


class Visit(TenantScopedModel):
    """One patient arrival at one department on one day (check-in)."""

    patient = models.ForeignKey(
        "claims.Patient",
        on_delete=models.PROTECT,
        related_name="visits",
    )
    facility_id = models.TextField()
    department = models.TextField()
    department_key = models.CharField(max_length=128, blank=True, default="")
    registered_on = models.DateField(default=timezone.localdate)
    requested_cpt_code = models.CharField(max_length=32, blank=True, default="")
    service_description = models.CharField(max_length=600, blank=True, default="")
    benefit_category = models.CharField(max_length=128, blank=True, default="")
    service_context_source = models.CharField(max_length=32, default="MANUAL")
    visit_type = models.CharField(max_length=32, choices=VisitType.choices)
    emirates_id_enc = models.BinaryField(null=True, blank=True)
    emirates_id_hash = models.TextField(null=True, blank=True)
    coverage = models.ForeignKey(
        "claims.Coverage",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="visits",
    )
    checked_in_at = models.DateTimeField()
    checked_in_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="checked_in_visits",
        db_column="checked_in_by",
    )
    eligibility_state = models.CharField(
        max_length=32,
        choices=EligibilityOutcome.choices,
        default=EligibilityOutcome.PENDING,
    )
    bypass_reason = models.TextField(null=True, blank=True)
    bypass_reconciled_at = models.DateTimeField(null=True, blank=True)
    eligibility_reference = models.CharField(max_length=128, null=True, blank=True)
    identity_verification_ref = models.CharField(max_length=255, null=True, blank=True)
    closed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "visit"
        indexes = [
            models.Index(fields=["tenant", "patient", "-checked_in_at"]),
            models.Index(fields=["tenant", "emirates_id_hash"]),
            models.Index(fields=["tenant", "eligibility_state", "-registered_on"]),
            models.Index(
                fields=["tenant", "patient", "department_key", "registered_on"],
                name="visit_tenant_pat_dept_day",
            ),
        ]

    def set_emirates_id(self, plain: str | None) -> None:
        if plain:
            self.emirates_id_enc = encrypt(plain)
            self.emirates_id_hash = hash_value(plain)
        else:
            self.emirates_id_enc = None
            self.emirates_id_hash = None

    def get_emirates_id(self) -> str | None:
        return decrypt(self.emirates_id_enc)


class ConsultationNote(TenantScopedModel):
    """Clinical record of one encounter; immutable once signed."""

    visit = models.ForeignKey(
        Visit, on_delete=models.CASCADE, related_name="consultation_notes"
    )
    encounter = models.ForeignKey(
        Encounter, on_delete=models.CASCADE, related_name="consultation_notes"
    )
    case = models.ForeignKey(
        "claims.Case",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="consultation_notes",
    )
    parent_note = models.ForeignKey(
        "self",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="addenda",
    )
    note_kind = models.CharField(
        max_length=32,
        choices=NoteKind.choices,
        default=NoteKind.CONSULTATION,
    )
    status = models.CharField(
        max_length=32,
        choices=NoteStatus.choices,
        default=NoteStatus.DRAFT,
    )
    signed_at = models.DateTimeField(null=True, blank=True)
    signed_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="signed_consultation_notes",
        db_column="signed_by",
    )
    signer_licence_id = models.TextField(null=True, blank=True)
    content_hash = models.BinaryField(null=True, blank=True)

    class Meta:
        db_table = "consultation_note"


class NoteSection(TenantScopedModel):
    """One of the five mandatory sections of a consultation note."""

    note = models.ForeignKey(
        ConsultationNote, on_delete=models.CASCADE, related_name="sections"
    )
    section = models.CharField(max_length=32, choices=NoteSectionKind.choices)
    body_enc = models.BinaryField()
    structured = models.JSONField(default=dict, blank=True)
    authored_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="note_sections",
        db_column="authored_by",
    )
    ai_assisted = models.BooleanField(default=False)

    class Meta:
        db_table = "note_section"
        constraints = [
            models.UniqueConstraint(
                fields=["note", "section"], name="uniq_note_section_note_section"
            )
        ]

    def set_body(self, plain: str) -> None:
        self.body_enc = encrypt(plain)

    def get_body(self) -> str | None:
        return decrypt(self.body_enc)


class ServiceOrder(TenantScopedModel):
    """Service ordered during a visit (distinct from billed service_line)."""

    visit = models.ForeignKey(
        Visit, on_delete=models.CASCADE, related_name="service_orders"
    )
    encounter = models.ForeignKey(
        Encounter, on_delete=models.CASCADE, related_name="service_orders"
    )
    note = models.ForeignKey(
        ConsultationNote,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="service_orders",
    )
    code = models.ForeignKey(
        "claims.DictCpt",
        on_delete=models.PROTECT,
        db_column="code",
        to_field="code",
        related_name="service_orders",
    )
    description = models.TextField()
    ordered_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="service_orders",
        db_column="ordered_by",
    )
    ordered_at = models.DateTimeField()
    auth_requirement = models.CharField(
        max_length=32,
        choices=AuthRequirement.choices,
        default=AuthRequirement.UNABLE_TO_DETERMINE,
    )
    auth_request = models.ForeignKey(
        "preauth.AuthorizationRequest",
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        db_column="auth_request_id",
        related_name="service_orders",
    )
    authorization_number = models.TextField(null=True, blank=True)
    release_state = models.CharField(
        max_length=32,
        choices=OrderReleaseState.choices,
        default=OrderReleaseState.BLOCKED,
    )
    patient_notified_at = models.DateTimeField(null=True, blank=True)
    patient_decision = models.CharField(
        max_length=32,
        choices=PatientDecision.choices,
        null=True,
        blank=True,
    )
    is_time_based = models.BooleanField(default=False)
    started_at = models.DateTimeField(null=True, blank=True)
    ended_at = models.DateTimeField(null=True, blank=True)
    measured_minutes = models.GeneratedField(
        expression=models.F("is_time_based"),
        output_field=models.IntegerField(null=True),
        db_persist=True,
        null=True,
        blank=True,
    )
    units = models.IntegerField(null=True, blank=True)
    performed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "service_order"


class DocumentationQuery(TenantScopedModel):
    """Query against a signed note; blocks billing until answered."""

    case = models.ForeignKey(
        "claims.Case",
        on_delete=models.CASCADE,
        related_name="documentation_queries",
    )
    note = models.ForeignKey(
        ConsultationNote,
        on_delete=models.CASCADE,
        related_name="documentation_queries",
    )
    reason = models.CharField(max_length=32, choices=QueryReason.choices)
    question = models.TextField()
    raised_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="documentation_queries_raised",
        db_column="raised_by",
    )
    raised_at = models.DateTimeField()
    status = models.CharField(
        max_length=32,
        choices=QueryStatus.choices,
        default=QueryStatus.OPEN,
    )
    response_note = models.ForeignKey(
        ConsultationNote,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="answered_queries",
    )
    responded_at = models.DateTimeField(null=True, blank=True)
    closed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "documentation_query"
