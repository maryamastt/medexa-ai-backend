from django.contrib import admin

from apps.denials.models import Appeal, Complaint, Denial


@admin.register(Denial)
class DenialAdmin(admin.ModelAdmin):
    list_display = ("id", "denial_number", "claim", "payer", "status", "amount")
    search_fields = ("denial_number", "denial_code")
    list_filter = ("status",)
    raw_id_fields = ("organization", "claim", "payer", "assigned_to")


@admin.register(Appeal)
class AppealAdmin(admin.ModelAdmin):
    list_display = ("id", "appeal_number", "denial", "status", "submitted_at")
    search_fields = ("appeal_number",)
    raw_id_fields = ("denial", "agent_run")


@admin.register(Complaint)
class ComplaintAdmin(admin.ModelAdmin):
    list_display = ("id", "complaint_number", "organization", "status", "deadline_at")
    search_fields = ("complaint_number", "subject")
    raw_id_fields = ("organization", "claim", "denial")
