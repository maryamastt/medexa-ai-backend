from django.contrib import admin

from apps.eligibility.models import EligibilityCheck


@admin.register(EligibilityCheck)
class EligibilityCheckAdmin(admin.ModelAdmin):
    list_display = ("id", "claim", "result", "confidence_score", "checked_at")
    list_filter = ("result",)
    raw_id_fields = ("claim", "coverage", "agent_run")
