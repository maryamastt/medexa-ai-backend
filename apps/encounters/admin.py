from django.contrib import admin

from apps.encounters.models import (
    AttestedCode,
    ClinicalFact,
    Encounter,
    EncounterSession,
    ProposedCode,
)


@admin.register(Encounter)
class EncounterAdmin(admin.ModelAdmin):
    list_display = (
        "display_code",
        "id",
        "patient",
        "facility",
        "clinician",
        "status",
        "encounter_date",
        "created_at",
    )
    list_filter = ("status", "care_setting", "facility", "created_at")
    search_fields = ("display_code", "id", "chief_complaint", "patient__mrn")
    raw_id_fields = ("organization", "facility", "patient", "clinician")
    readonly_fields = ("sequence_id", "display_code", "created_at", "updated_at")
    ordering = ("-encounter_date", "-id")


@admin.register(EncounterSession)
class EncounterSessionAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "encounter",
        "session_key",
        "status",
        "duration_seconds",
        "started_at",
        "ended_at",
    )
    list_filter = ("status",)
    search_fields = ("session_key", "encounter__display_code")
    raw_id_fields = ("encounter",)
    readonly_fields = ("created_at", "updated_at")


@admin.register(ClinicalFact)
class ClinicalFactAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "encounter",
        "fact_type",
        "text",
        "confidence",
        "source",
        "created_at",
    )
    list_filter = ("fact_type", "source", "created_at")
    search_fields = ("text", "evidence_span", "encounter__display_code")
    raw_id_fields = ("encounter",)
    readonly_fields = ("created_at", "updated_at")


@admin.register(ProposedCode)
class ProposedCodeAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "encounter",
        "code_system",
        "code",
        "description",
        "confidence",
        "status",
        "proposed_by",
        "created_at",
    )
    list_filter = ("code_system", "status", "proposed_by", "created_at")
    search_fields = ("code", "description", "evidence_text", "encounter__display_code")
    raw_id_fields = ("encounter", "session")
    readonly_fields = ("created_at", "updated_at")
    ordering = ("-confidence", "-id")


@admin.register(AttestedCode)
class AttestedCodeAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "encounter",
        "proposed_code",
        "code_system",
        "code",
        "description",
        "status",
        "clinician",
        "attested_at",
    )
    list_filter = ("code_system", "status", "attested_at")
    search_fields = ("code", "description", "encounter__display_code")
    raw_id_fields = ("encounter", "proposed_code", "clinician")
    readonly_fields = ("attested_at", "created_at", "updated_at")
    ordering = ("-attested_at", "-id")
