from django.contrib import admin

from apps.preauth.models import PreAuthRequest, PriorAuthPolicy, RuleLayerResult


@admin.register(PriorAuthPolicy)
class PriorAuthPolicyAdmin(admin.ModelAdmin):
    list_display = ("id", "payer", "service_code", "service_label", "requirement")
    list_filter = ("requirement",)
    search_fields = ("service_code", "service_label", "policy_ref", "payer")


class RuleLayerResultInline(admin.TabularInline):
    model = RuleLayerResult
    extra = 0
    raw_id_fields = ("rule", "rule_version")


@admin.register(PreAuthRequest)
class PreAuthRequestAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "service_order",
        "requirement",
        "review_status",
        "submission_status",
        "payer_decision",
        "approval_likelihood",
    )
    list_filter = ("requirement", "review_status", "submission_status", "payer_decision")
    raw_id_fields = ("tenant", "service_order")
    inlines = [RuleLayerResultInline]
