from django.contrib import admin

from apps.encounters.models import (
    AttestedCode,
    ClinicalFact,
    DisplayCodeCounter,
    Encounter,
    EncounterSession,
    ProposedCode,
)


@admin.register(DisplayCodeCounter)
class DisplayCodeCounterAdmin(admin.ModelAdmin):
    list_display = ("prefix", "value")


class ProposedCodeInline(admin.TabularInline):
    model = ProposedCode
    extra = 0


class AttestedCodeInline(admin.TabularInline):
    model = AttestedCode
    extra = 0


@admin.register(Encounter)
class EncounterAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "display_code",
        "patient",
        "clinician",
        "status",
        "primary_language_hint",
        "care_setting",
        "encounter_date",
    )
    list_filter = ("status", "care_setting", "primary_language_hint")
    search_fields = ("display_code", "chief_complaint", "transcript")
    raw_id_fields = ("organization", "facility", "patient", "clinician")
    readonly_fields = ("sequence_id", "display_code", "created_at", "updated_at")
    inlines = [ProposedCodeInline, AttestedCodeInline]


@admin.register(EncounterSession)
class EncounterSessionAdmin(admin.ModelAdmin):
    list_display = ("id", "encounter", "session_key", "status", "duration_seconds")
    list_filter = ("status",)
    raw_id_fields = ("encounter",)


@admin.register(ClinicalFact)
class ClinicalFactAdmin(admin.ModelAdmin):
    list_display = ("id", "encounter", "fact_type", "source", "confidence")
    list_filter = ("fact_type", "source")
    raw_id_fields = ("encounter",)


@admin.register(ProposedCode)
class ProposedCodeAdmin(admin.ModelAdmin):
    list_display = ("id", "encounter", "code_system", "code", "confidence")
    list_filter = ("code_system",)
    raw_id_fields = ("encounter", "session")


@admin.register(AttestedCode)
class AttestedCodeAdmin(admin.ModelAdmin):
    list_display = ("id", "encounter", "code_system", "code", "status", "clinician")
    list_filter = ("status", "code_system")
    raw_id_fields = ("encounter", "proposed_code", "clinician")
