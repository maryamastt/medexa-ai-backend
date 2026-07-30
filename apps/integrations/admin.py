from django.contrib import admin

from apps.integrations.models import IntegrationConnection


@admin.register(IntegrationConnection)
class IntegrationConnectionAdmin(admin.ModelAdmin):
    list_display = ("id", "organization", "kind", "label", "status")
    list_filter = ("kind", "status")
    raw_id_fields = ("organization",)
