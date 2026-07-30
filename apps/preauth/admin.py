from django.contrib import admin

from apps.preauth.models import PreAuthRequest


@admin.register(PreAuthRequest)
class PreAuthRequestAdmin(admin.ModelAdmin):
    list_display = ("id", "claim", "result", "confidence_score", "checked_at")
    list_filter = ("result",)
    raw_id_fields = ("claim", "agent_run")
