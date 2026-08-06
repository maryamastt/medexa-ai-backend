from django.contrib import admin

from apps.reconciliation.models import (
    DenialHandoff,
    LedgerEntry,
    ReconciliationReview,
    Remittance,
    RemittanceLine,
)


class RemittanceLineInline(admin.TabularInline):
    model = RemittanceLine
    extra = 0


@admin.register(Remittance)
class RemittanceAdmin(admin.ModelAdmin):
    list_display = (
        "remittance_number",
        "claim_ref",
        "status",
        "payer",
        "billed_amount",
        "paid_amount",
        "variance_amount",
    )
    list_filter = ("status",)
    search_fields = ("remittance_number", "claim_ref")
    inlines = [RemittanceLineInline]


admin.site.register(LedgerEntry)
admin.site.register(ReconciliationReview)
admin.site.register(DenialHandoff)
