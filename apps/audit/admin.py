from django.contrib import admin

from apps.audit.models import AuditEvent


@admin.register(AuditEvent)
class AuditEventAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "action",
        "entity_type",
        "entity_id",
        "encounter",
        "actor",
        "created_at",
    )
    list_filter = ("actor_type", "action")
    search_fields = ("action", "entity_id", "claim_id")
    raw_id_fields = ("organization", "actor", "encounter")
    readonly_fields = (
        "organization",
        "actor",
        "encounter",
        "actor_type",
        "action",
        "entity_type",
        "entity_id",
        "claim_id",
        "payload",
        "created_at",
    )

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False
