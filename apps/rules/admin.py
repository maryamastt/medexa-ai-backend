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
    list_display = ("id", "code", "workflow_step", "status", "source", "payer")
    search_fields = ("code", "scope", "condition")
    list_filter = ("workflow_step", "status", "source")
    raw_id_fields = ("tenant",)


admin.site.register(RuleVersion)
admin.site.register(BrvrRule)
admin.site.register(RegulatoryRule)
admin.site.register(AdmissionRule)
admin.site.register(ResolutionCategory)
