from django.contrib import admin

from .models import AgentDecision, AuditEvent


@admin.register(AgentDecision)
class AgentDecisionAdmin(admin.ModelAdmin):
    list_display = (
        "request_id",
        "claim_id",
        "encounter_id",
        "decision",
        "resulting_claim_status",
        "created_at",
    )
    search_fields = ("request_id", "claim_id", "encounter_id", "decision")
    readonly_fields = (
        "request_id",
        "claim_id",
        "encounter_id",
        "agent_name",
        "decision",
        "resulting_claim_status",
        "applied_rules",
        "requires_human_review",
        "next_action",
        "created_at",
    )

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


@admin.register(AuditEvent)
class AuditEventAdmin(admin.ModelAdmin):
    list_display = (
        "event_type",
        "request_id",
        "claim_id",
        "new_status",
        "result",
        "timestamp",
    )
    search_fields = ("request_id", "claim_id", "encounter_id", "event_type")
    readonly_fields = (
        "id",
        "event_type",
        "request_id",
        "claim_id",
        "encounter_id",
        "previous_status",
        "new_status",
        "result",
        "mock_scenario",
        "timestamp",
        "sanitized_metadata",
    )

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False
