from django.contrib import admin

from apps.reconciliation.models import Remittance


@admin.register(Remittance)
class RemittanceAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "remittance_number",
        "organization",
        "payer",
        "status",
        "paid_amount",
    )
    search_fields = ("remittance_number",)
    raw_id_fields = ("organization", "payer", "claim")
