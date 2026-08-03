from django.contrib import admin

from apps.preauth.models import PreAuthRequest, PriorAuthPolicy


@admin.register(PriorAuthPolicy)
class PriorAuthPolicyAdmin(admin.ModelAdmin):
    list_display = ("id", "payer", "cpt_code", "pre_auth_required", "is_active")
    list_filter = ("pre_auth_required", "is_active")
    search_fields = ("cpt_code",)
    raw_id_fields = ("payer",)


@admin.register(PreAuthRequest)
class PreAuthRequestAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "claim",
        "result",
        "auth_status",
        "aggregate_action",
        "confidence_score",
        "checked_at",
    )
    list_filter = ("result", "aggregate_action", "auth_status", "policy_pre_auth_required")
    raw_id_fields = ("claim", "agent_run")
