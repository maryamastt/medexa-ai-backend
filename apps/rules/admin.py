from django.contrib import admin

from apps.rules.models import (
    AdmissionRule,
    BrvrRule,
    RegulatoryRule,
    ResolutionCategory,
    Rule,
    RuleVersion,
)


@admin.register(Rule)
class RuleAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "code",
        "workflow_step",
        "status",
        "source",
        "payer",
        "encounter_class",
        "facility_id",
    )
    search_fields = ("code", "scope", "condition", "payer")
    list_filter = ("workflow_step", "status", "source")
    raw_id_fields = ("tenant",)


@admin.register(RuleVersion)
class RuleVersionAdmin(admin.ModelAdmin):
    list_display = (
        "id",
        "rule",
        "version",
        "effective_date",
        "effective_to",
        "outcome",
        "reason_code",
        "published_at",
    )
    list_filter = ("outcome",)
    search_fields = ("rule__code", "condition", "reason_code", "text")
    raw_id_fields = ("rule",)


admin.site.register(BrvrRule)


@admin.register(RegulatoryRule)
class RegulatoryRuleAdmin(admin.ModelAdmin):
    list_display = ("id", "key", "category", "authority", "rule")
    list_filter = ("category", "authority")
    search_fields = ("key", "title", "citation")
    raw_id_fields = ("rule",)


@admin.register(AdmissionRule)
class AdmissionRuleAdmin(admin.ModelAdmin):
    list_display = ("id", "code", "payer", "status", "rule")
    list_filter = ("status",)
    search_fields = ("code", "payer")
    raw_id_fields = ("tenant", "rule")


admin.site.register(ResolutionCategory)
