from django.contrib import admin

from apps.rules.models import Rule, RuleCitation


class RuleCitationInline(admin.TabularInline):
    model = RuleCitation
    extra = 0


@admin.register(Rule)
class RuleAdmin(admin.ModelAdmin):
    list_display = (
        "rule_id",
        "rule_code",
        "name",
        "rule_type",
        "workflow_step",
        "action",
        "severity",
        "is_active",
        "payer",
    )
    search_fields = ("rule_code", "name", "code")
    list_filter = (
        "rule_type",
        "workflow_step",
        "is_active",
        "source",
        "action",
        "severity",
    )
    raw_id_fields = ("organization", "payer", "created_by")
    inlines = [RuleCitationInline]


@admin.register(RuleCitation)
class RuleCitationAdmin(admin.ModelAdmin):
    list_display = ("id", "rule", "title", "reference")
    raw_id_fields = ("rule",)
