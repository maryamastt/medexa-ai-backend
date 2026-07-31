from django.contrib import admin

from .models import ClinicalFact


@admin.register(ClinicalFact)
class ClinicalFactAdmin(admin.ModelAdmin):
    list_display = (
        "display_code",
        "id",
        "encounter",
        "negation",
        "experiencer",
        "timing",
        "source_language",
        "extracted_by",
        "created_at",
    )
    list_filter = ("negation", "experiencer", "timing", "extracted_by", "created_at")
    search_fields = (
        "display_code",
        "id",
        "fact_text",
        "normalized_text",
        "encounter__display_code",
    )
    raw_id_fields = ("encounter",)
    filter_horizontal = ("transcript_segments",)
    readonly_fields = ("id", "sequence_id", "display_code", "created_at")
    ordering = ("-created_at",)
