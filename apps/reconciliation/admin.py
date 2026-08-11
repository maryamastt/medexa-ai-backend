from django.contrib import admin

from apps.reconciliation.models import Reconciliation, RemitLine, Remittance, Variance


class RemitLineInline(admin.TabularInline):
    model = RemitLine
    extra = 0


@admin.register(Remittance)
class RemittanceAdmin(admin.ModelAdmin):
    list_display = ("id", "payment_reference", "date_settlement", "received_at")
    search_fields = ("payment_reference",)
    raw_id_fields = ("tenant", "claim_submission")
    inlines = [RemitLineInline]


@admin.register(RemitLine)
class RemitLineAdmin(admin.ModelAdmin):
    list_display = ("id", "remittance", "activity_id", "code", "status", "payment_amount_aed")
    list_filter = ("status",)
    raw_id_fields = ("tenant", "remittance")


@admin.register(Reconciliation)
class ReconciliationAdmin(admin.ModelAdmin):
    list_display = ("id", "claim_id", "status", "billed_aed", "paid_aed", "variance_aed")
    list_filter = ("status",)
    search_fields = ("claim_id",)
    raw_id_fields = ("tenant", "case", "payer")


@admin.register(Variance)
class VarianceAdmin(admin.ModelAdmin):
    list_display = ("id", "reconciliation", "amount_aed", "denial_code", "routed_to_appeal")
    raw_id_fields = ("tenant", "reconciliation", "remit_line")
