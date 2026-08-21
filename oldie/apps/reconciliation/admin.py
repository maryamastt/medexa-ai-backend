from django.contrib import admin

from apps.reconciliation.models import (
    ReconException,
    Reconciliation,
    RemitLine,
    Remittance,
    Variance,
)


class RemitLineInline(admin.TabularInline):
    model = RemitLine
    extra = 0


@admin.register(Remittance)
class RemittanceAdmin(admin.ModelAdmin):
    list_display = ("id", "payment_reference", "parse_status", "date_settlement", "received_at")
    list_filter = ("parse_status",)
    search_fields = ("payment_reference",)
    raw_id_fields = ("tenant", "claim_submission")
    inlines = [RemitLineInline]


@admin.register(RemitLine)
class RemitLineAdmin(admin.ModelAdmin):
    list_display = ("id", "remittance", "activity_id", "code", "status", "service_line", "payment_amount_aed")
    list_filter = ("status",)
    raw_id_fields = ("tenant", "remittance", "service_line")


@admin.register(Reconciliation)
class ReconciliationAdmin(admin.ModelAdmin):
    list_display = ("id", "claim_id", "status", "investigation_status", "billed_aed", "paid_aed", "variance_aed")
    list_filter = ("status", "investigation_status")
    search_fields = ("claim_id",)
    raw_id_fields = ("tenant", "case", "payer", "remittance", "agent_decision")


@admin.register(Variance)
class VarianceAdmin(admin.ModelAdmin):
    list_display = ("id", "reconciliation", "amount_aed", "status", "reason_code", "owner", "due_at", "routed_to_appeal")
    list_filter = ("status", "reason_code")
    raw_id_fields = ("tenant", "reconciliation", "remit_line", "service_line", "owner")


@admin.register(ReconException)
class ReconExceptionAdmin(admin.ModelAdmin):
    list_display = ("id", "reconciliation", "kind", "status", "resolution_kind", "resolved_at")
    list_filter = ("kind", "status")
    raw_id_fields = ("tenant", "reconciliation", "service_line", "remit_line", "resolved_by")
