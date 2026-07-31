from django.contrib import admin

from .models import AttestedCode, ProposedCode


@admin.register(ProposedCode)
class ProposedCodeAdmin(admin.ModelAdmin):
    list_display = (
        "display_code",
        "id",
        "encounter",
        "clinical_fact",
        "code_system",
        "code",
        "description",
        "confidence",
        "status",
        "created_at",
    )
    list_filter = ("code_system", "status", "created_at")
    search_fields = ("display_code", "id", "code", "description", "encounter__display_code")
    raw_id_fields = ("encounter", "clinical_fact")
    readonly_fields = ("id", "sequence_id", "display_code", "created_at")
    ordering = ("-confidence",)


@admin.register(AttestedCode)
class AttestedCodeAdmin(admin.ModelAdmin):
    list_display = (
        "display_code",
        "id",
        "encounter",
        "proposed_code",
        "code_system",
        "code",
        "description",
        "approved_by",
        "decided_at",
    )
    list_filter = ("code_system", "decided_at")
    search_fields = (
        "display_code",
        "id",
        "code",
        "description",
        "approved_by",
        "encounter__display_code",
    )
    raw_id_fields = ("encounter", "proposed_code")
    readonly_fields = ("id", "sequence_id", "display_code", "decided_at")
    ordering = ("-decided_at",)
