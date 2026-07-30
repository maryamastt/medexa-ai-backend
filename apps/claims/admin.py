from django.contrib import admin

from apps.claims.models import (
    Claim,
    ClaimComment,
    ClaimLine,
    ClaimMissingInfoItem,
    ClaimStatusHistory,
    Coverage,
    InboxItem,
    Patient,
    Payer,
    PayerPlaybookItem,
    SlaPolicy,
    Stay,
)


@admin.register(Payer)
class PayerAdmin(admin.ModelAdmin):
    list_display = ("id", "code", "name", "country", "is_active")
    search_fields = ("code", "name")
    list_filter = ("is_active", "country")


@admin.register(PayerPlaybookItem)
class PayerPlaybookItemAdmin(admin.ModelAdmin):
    list_display = ("id", "payer", "sort_order", "is_active")
    list_filter = ("is_active",)
    raw_id_fields = ("payer",)


@admin.register(SlaPolicy)
class SlaPolicyAdmin(admin.ModelAdmin):
    list_display = ("id", "organization", "payer", "workflow_step", "sla_minutes", "is_active")
    list_filter = ("is_active", "workflow_step")
    raw_id_fields = ("organization", "payer")


@admin.register(Patient)
class PatientAdmin(admin.ModelAdmin):
    list_display = ("id", "mrn", "first_name", "last_name", "organization", "facility", "is_active")
    search_fields = ("mrn", "first_name", "last_name", "emirates_id")
    list_filter = ("is_active", "gender")
    raw_id_fields = ("organization", "facility")


@admin.register(Coverage)
class CoverageAdmin(admin.ModelAdmin):
    list_display = ("id", "patient", "payer", "member_id", "status")
    list_filter = ("status",)
    raw_id_fields = ("patient", "payer")


class ClaimLineInline(admin.TabularInline):
    model = ClaimLine
    extra = 0


@admin.register(Claim)
class ClaimAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "claim_number",
        "status",
        "pipeline_stage",
        "patient",
        "payer",
        "total_amount",
    )
    search_fields = ("claim_number", "procedure_summary")
    list_filter = ("status", "claim_type")
    raw_id_fields = (
        "organization",
        "facility",
        "patient",
        "payer",
        "coverage",
        "encounter",
        "assigned_to",
        "created_by",
    )
    inlines = [ClaimLineInline]


@admin.register(ClaimLine)
class ClaimLineAdmin(admin.ModelAdmin):
    list_display = ("id", "claim", "line_number", "cpt_code")
    raw_id_fields = ("claim", "attested_code")


@admin.register(ClaimStatusHistory)
class ClaimStatusHistoryAdmin(admin.ModelAdmin):
    list_display = ("id", "claim", "from_status", "to_status", "source", "created_at")
    list_filter = ("source",)
    raw_id_fields = ("claim", "changed_by")


@admin.register(ClaimMissingInfoItem)
class ClaimMissingInfoItemAdmin(admin.ModelAdmin):
    list_display = ("id", "claim", "label", "status", "points_if_resolved")
    raw_id_fields = ("claim",)


@admin.register(ClaimComment)
class ClaimCommentAdmin(admin.ModelAdmin):
    list_display = ("id", "claim", "author", "is_internal", "created_at")
    raw_id_fields = ("claim", "author")


@admin.register(Stay)
class StayAdmin(admin.ModelAdmin):
    list_display = ("id", "stay_number", "patient", "status", "admitted_at")
    search_fields = ("stay_number",)
    raw_id_fields = ("organization", "facility", "patient", "payer", "assigned_to")


@admin.register(InboxItem)
class InboxItemAdmin(admin.ModelAdmin):
    list_display = ("id", "title", "item_type", "status", "priority", "organization")
    list_filter = ("item_type", "status", "priority")
    search_fields = ("title", "subtitle")
    raw_id_fields = (
        "organization",
        "claim",
        "stay",
        "denial",
        "divergence",
        "payer",
        "assigned_to",
    )
