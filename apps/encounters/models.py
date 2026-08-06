from django.conf import settings
from django.db import models

from apps.accounts.models import Facility, Organization, TimeStampedModel
from apps.claims.models import Patient


class DisplayCodeCounter(models.Model):
    """Per-prefix counter for human-readable display codes (EN-1, AS-1, etc.)."""

    prefix = models.CharField(max_length=8, primary_key=True)
    value = models.PositiveIntegerField(default=0)

    class Meta:
        db_table = "display_code_counters"

    def __str__(self):
        return f"{self.prefix}={self.value}"


class Encounter(TimeStampedModel):
    class Status(models.TextChoices):
        SCHEDULED = "scheduled", "Scheduled"
        IN_PROGRESS = "in_progress", "In Progress"
        TRANSCRIBED = "transcribed", "Transcribed"
        READY_FOR_ATTESTATION = "ready_for_attestation", "Ready for Attestation"
        CODES_PROPOSED = "codes_proposed", "Codes Proposed"
        ATTESTED = "attested", "Attested"
        CLAIM_GENERATED = "claim_generated", "Claim Generated"
        CANCELLED = "cancelled", "Cancelled"

    class Language(models.TextChoices):
        AR = "ar", "Arabic"
        EN = "en", "English"
        MIXED = "mixed", "Mixed"
        UNKNOWN = "unknown", "Unknown"

    class CareSetting(models.TextChoices):
        OUTPATIENT = "outpatient", "Outpatient"
        INPATIENT = "inpatient", "Inpatient"

    DISPLAY_CODE_PREFIX = "EN"

    organization = models.ForeignKey(
        Organization, on_delete=models.CASCADE, related_name="encounters"
    )
    facility = models.ForeignKey(
        Facility, on_delete=models.PROTECT, related_name="encounters"
    )
    patient = models.ForeignKey(
        Patient, on_delete=models.PROTECT, related_name="encounters"
    )
    clinician = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.PROTECT,
        related_name="encounters",
    )
    care_setting = models.CharField(
        max_length=32, choices=CareSetting.choices, default=CareSetting.OUTPATIENT
    )
    encounter_date = models.DateTimeField()
    started_at = models.DateTimeField(null=True, blank=True)
    ended_at = models.DateTimeField(null=True, blank=True)
    status = models.CharField(
        max_length=32, choices=Status.choices, default=Status.SCHEDULED
    )
    primary_language_hint = models.CharField(
        max_length=10,
        choices=Language.choices,
        default=Language.UNKNOWN,
        blank=True,
    )
    sequence_id = models.PositiveIntegerField(unique=True, editable=False, null=True)
    display_code = models.CharField(
        max_length=32, unique=True, db_index=True, editable=False, null=True, blank=True
    )
    transcript = models.TextField(blank=True)
    # Speaker-labeled segments for recording UI: [{speaker, text, start, end}]
    transcript_segments = models.JSONField(default=list, blank=True)
    soap_note = models.TextField(blank=True)
    chief_complaint = models.CharField(max_length=512, blank=True)
    # Upcoming-session strip on /new-medexa
    preauth_ref = models.CharField(max_length=64, blank=True)  # PA-2026-…
    nphies_status = models.CharField(max_length=64, blank=True)
    operational_notes = models.TextField(blank=True)

    class Meta:
        db_table = "encounters"

    def save(self, *args, **kwargs):
        if self.sequence_id is None:
            from apps.ambient_listening.ambient_listening.display_codes import (
                allocate_sequence_id,
            )

            self.sequence_id = allocate_sequence_id(self.DISPLAY_CODE_PREFIX)
        if not self.display_code and self.sequence_id is not None:
            self.display_code = f"{self.DISPLAY_CODE_PREFIX}-{self.sequence_id}"
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.display_code or f'ENC-{self.pk}'} {self.patient}"


class EncounterSession(TimeStampedModel):
    """Ambient recording session (`/new-medexa/recording/session-*`)."""

    class Status(models.TextChoices):
        SCHEDULED = "scheduled", "Scheduled"
        RECORDING = "recording", "Recording"
        PROCESSING = "processing", "Processing"
        COMPLETED = "completed", "Completed"
        FAILED = "failed", "Failed"

    encounter = models.ForeignKey(
        Encounter, on_delete=models.CASCADE, related_name="sessions"
    )
    session_key = models.CharField(max_length=64, blank=True)  # session-1 style key
    title = models.CharField(max_length=255, blank=True)
    audio_url = models.URLField(blank=True)
    duration_seconds = models.PositiveIntegerField(default=0)
    transcript_text = models.TextField(blank=True)
    status = models.CharField(
        max_length=32, choices=Status.choices, default=Status.SCHEDULED
    )
    started_at = models.DateTimeField(null=True, blank=True)
    ended_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        db_table = "encounter_sessions"


class ClinicalFact(TimeStampedModel):
    class FactType(models.TextChoices):
        SYMPTOM = "symptom", "Symptom"
        DIAGNOSIS_MENTION = "diagnosis_mention", "Diagnosis Mention"
        PROCEDURE_MENTION = "procedure_mention", "Procedure Mention"
        MEDICATION = "medication", "Medication"
        HISTORY = "history", "History"
        OTHER = "other", "Other"

    encounter = models.ForeignKey(
        Encounter, on_delete=models.CASCADE, related_name="clinical_facts"
    )
    fact_type = models.CharField(max_length=64, choices=FactType.choices)
    text = models.TextField()
    evidence_span = models.TextField(blank=True)
    speaker = models.CharField(max_length=64, blank=True)
    confidence = models.FloatField(default=0.0)
    source = models.CharField(max_length=64, default="nlp")

    class Meta:
        db_table = "clinical_facts"


class ProposedCode(TimeStampedModel):
    class CodeSystem(models.TextChoices):
        ICD10 = "ICD10", "ICD-10"
        CPT = "CPT", "CPT"
        EM = "EM", "E/M"
        HCPCS = "HCPCS", "HCPCS"

    class Status(models.TextChoices):
        PROPOSED = "proposed", "Proposed"
        CONFIRMED = "confirmed", "Confirmed"
        REJECTED = "rejected", "Rejected"

    encounter = models.ForeignKey(
        Encounter, on_delete=models.CASCADE, related_name="proposed_codes"
    )
    session = models.ForeignKey(
        EncounterSession,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="proposed_codes",
    )
    code_system = models.CharField(max_length=16, choices=CodeSystem.choices)
    code = models.CharField(max_length=32)
    description = models.CharField(max_length=512, blank=True)
    evidence_text = models.TextField(blank=True)
    start_time = models.CharField(max_length=32, blank=True)
    end_time = models.CharField(max_length=32, blank=True)
    confidence = models.FloatField(default=0.0)
    proposed_by = models.CharField(max_length=64, default="system")
    status = models.CharField(
        max_length=32, choices=Status.choices, default=Status.PROPOSED
    )

    class Meta:
        db_table = "proposed_codes"


class AttestedCode(TimeStampedModel):
    class Status(models.TextChoices):
        ACCEPTED = "accepted", "Accepted"
        MODIFIED = "modified", "Modified"
        REJECTED = "rejected", "Rejected"

    encounter = models.ForeignKey(
        Encounter, on_delete=models.CASCADE, related_name="attested_codes"
    )
    proposed_code = models.ForeignKey(
        ProposedCode,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="attestations",
    )
    clinician = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="attested_codes"
    )
    code_system = models.CharField(max_length=16, choices=ProposedCode.CodeSystem.choices)
    code = models.CharField(max_length=32)
    description = models.CharField(max_length=512, blank=True)
    status = models.CharField(
        max_length=32, choices=Status.choices, default=Status.ACCEPTED
    )
    attested_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        db_table = "attested_codes"
