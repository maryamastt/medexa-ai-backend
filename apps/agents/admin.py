from django.contrib import admin

from apps.agents.models import (
    Agent,
    AgentDecision,
    AgentRun,
    Divergence,
    HumanReview,
    TrustGraduation,
)


@admin.register(Agent)
class AgentAdmin(admin.ModelAdmin):
    list_display = ("id", "agent_type", "name", "version", "region", "is_active")
    list_filter = ("agent_type", "is_active")


@admin.register(AgentRun)
class AgentRunAdmin(admin.ModelAdmin):
    list_display = ("id", "claim", "agent", "mode", "status", "started_at")
    list_filter = ("mode", "status")
    raw_id_fields = ("claim", "agent")


@admin.register(AgentDecision)
class AgentDecisionAdmin(admin.ModelAdmin):
    list_display = ("id", "agent_run", "decision", "confidence_score")
    list_filter = ("decision",)
    raw_id_fields = ("agent_run",)
    filter_horizontal = ("cited_rules", "cited_chunks")


@admin.register(HumanReview)
class HumanReviewAdmin(admin.ModelAdmin):
    list_display = ("id", "claim", "reviewer", "decision", "reviewed_at")
    list_filter = ("decision",)
    raw_id_fields = ("claim", "agent_decision", "reviewer")


@admin.register(Divergence)
class DivergenceAdmin(admin.ModelAdmin):
    list_display = ("id", "claim", "status", "resolution", "workflow_step")
    list_filter = ("status", "resolution")
    raw_id_fields = (
        "claim",
        "agent_decision",
        "human_review",
        "learned_rule",
        "resolved_by",
    )


@admin.register(TrustGraduation)
class TrustGraduationAdmin(admin.ModelAdmin):
    list_display = ("id", "agent", "payer", "mode", "accuracy_rate", "case_count")
    list_filter = ("mode",)
    raw_id_fields = ("agent", "payer")
