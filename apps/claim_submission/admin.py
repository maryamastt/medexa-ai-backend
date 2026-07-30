from django.contrib import admin

from apps.claim_submission.models import ClaimSubmission


@admin.register(ClaimSubmission)
class ClaimSubmissionAdmin(admin.ModelAdmin):
    list_display = ("id", "claim", "status", "dhpo_reference", "submitted_at")
    list_filter = ("status",)
    raw_id_fields = ("claim", "agent_run")
