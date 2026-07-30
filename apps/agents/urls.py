from django.urls import path

from apps.agents.views import (
    AgentDecisionViewSet,
    AgentRunViewSet,
    AgentViewSet,
    DivergenceViewSet,
    HumanReviewViewSet,
)

# Catalog (mounted at /api/agent/)
agent_list = AgentViewSet.as_view({"get": "list"})
agent_detail = AgentViewSet.as_view({"get": "retrieve"})

catalog_urlpatterns = [
    path("", agent_list, name="agent-catalog-list"),
    path("<int:pk>/", agent_detail, name="agent-catalog-detail"),
]

# Claim-scoped (mounted at /api/claim/<claim_id>/)
agent_run_list = AgentRunViewSet.as_view({"get": "list"})
agent_run_detail = AgentRunViewSet.as_view({"get": "retrieve"})
agent_decision_list = AgentDecisionViewSet.as_view({"get": "list"})
agent_decision_detail = AgentDecisionViewSet.as_view({"get": "retrieve"})
human_review_list = HumanReviewViewSet.as_view({"get": "list", "post": "create"})
human_review_detail = HumanReviewViewSet.as_view({"get": "retrieve"})
divergence_list = DivergenceViewSet.as_view({"get": "list"})
divergence_detail = DivergenceViewSet.as_view(
    {"get": "retrieve", "patch": "partial_update"}
)
divergence_resolve = DivergenceViewSet.as_view({"post": "resolve"})

claim_scoped_urlpatterns = [
    path("agent-run/", agent_run_list, name="agent-run-list"),
    path("agent-run/<int:pk>/", agent_run_detail, name="agent-run-detail"),
    path("agent-decision/", agent_decision_list, name="agent-decision-list"),
    path(
        "agent-decision/<int:pk>/",
        agent_decision_detail,
        name="agent-decision-detail",
    ),
    path("human-review/", human_review_list, name="human-review-list"),
    path("human-review/<int:pk>/", human_review_detail, name="human-review-detail"),
    path("divergence/", divergence_list, name="divergence-list"),
    path("divergence/<int:pk>/", divergence_detail, name="divergence-detail"),
    path(
        "divergence/<int:pk>/resolve/",
        divergence_resolve,
        name="divergence-resolve",
    ),
]

# Back-compat name used by older includes
urlpatterns = catalog_urlpatterns
