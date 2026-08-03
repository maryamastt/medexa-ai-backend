from django.contrib import admin

from .models import SoapNote


@admin.register(SoapNote)
class SoapNoteAdmin(admin.ModelAdmin):
    list_display = (
        "display_code",
        "id",
        "encounter",
        "generated_by",
        "is_edited",
        "generated_at",
        "last_edited_at",
    )
    list_filter = ("generated_by", "is_edited", "generated_at")
    search_fields = ("display_code", "id", "encounter__display_code")
    raw_id_fields = ("encounter",)
    filter_horizontal = ("source_clinical_facts",)
    readonly_fields = (
        "id",
        "sequence_id",
        "display_code",
        "generated_subjective",
        "generated_objective",
        "generated_assessment",
        "generated_plan",
        "generated_by",
        "generated_at",
        "last_edited_by",
        "last_edited_at",
        "is_edited",
    )
