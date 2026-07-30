from django.contrib import admin

from apps.documents.models import Document


@admin.register(Document)
class DocumentAdmin(admin.ModelAdmin):
    list_display = ("id", "title", "kind", "organization", "created_at")
    list_filter = ("kind",)
    search_fields = ("title",)
    raw_id_fields = ("organization", "claim", "encounter", "uploaded_by")
