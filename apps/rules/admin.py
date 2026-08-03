from django.contrib import admin

from apps.rules.models import Rule, RuleCitation


@admin.register(Rule)
class RuleAdmin(admin.ModelAdmin):
    list_display = (
        "rule_id",
        "rule_code",
        "name",
        "rule_type",
        "workflow_step",
        "status",
        "action",
        "severity",
        "effective_from",
        "effective_to",
        "is_active",
        "payer",
    )
    search_fields = ("rule_code", "name", "code")
    list_filter = (
        "rule_type",
        "workflow_step",
        "status",
        "is_active",
        "source",
        "action",
        "severity",
    )
    raw_id_fields = (
        "organization",
        "payer",
        "created_by",
        "superseded_by",
        "source_divergence",
    )


@admin.register(RuleCitation)
class RuleCitationAdmin(admin.ModelAdmin):
    list_display = ("citation_id", "agent_run", "rule", "result", "created_at")
    list_filter = ("result",)
    search_fields = ("detail", "rule__rule_code")
    raw_id_fields = ("agent_run", "rule")
