from django.contrib import admin

from apps.encounters.models import (
    ConsultationNote,
    DocumentationQuery,
    Encounter,
    NoteSection,
    ServiceOrder,
    Visit,
)


@admin.register(Encounter)
class EncounterAdmin(admin.ModelAdmin):
    list_display = ("id", "patient", "facility_id", "clinician_id", "encounter_type", "start_at")
    list_filter = ("encounter_type",)
    search_fields = ("facility_id", "clinician_id", "fhir_encounter_id")
    raw_id_fields = ("tenant", "patient", "case")


@admin.register(Visit)
class VisitAdmin(admin.ModelAdmin):
    list_display = ("id", "patient", "facility_id", "department", "visit_type", "checked_in_at")
    list_filter = ("visit_type", "eligibility_state")
    raw_id_fields = ("tenant", "patient", "coverage", "checked_in_by")


admin.site.register(ConsultationNote)
admin.site.register(NoteSection)
admin.site.register(ServiceOrder)
admin.site.register(DocumentationQuery)
