from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.agents.views import (
    AgentDecisionViewSet,
    DivergenceViewSet,
    GoneView,
    TrustGraduationViewSet,
)

router = DefaultRouter()
router.register("agent-decisions", AgentDecisionViewSet, basename="agent-decision")
router.register("divergences", DivergenceViewSet, basename="divergence")
router.register("trust-graduation", TrustGraduationViewSet, basename="trust-graduation")

urlpatterns = [path("", include(router.urls))]

# Deleted AgentRun / HumanReview — claim-scoped routes return 410.
gone = GoneView.as_view()

claim_scoped_urlpatterns = [
    path("agent-run/", gone, name="agent-run-list"),
    path("agent-run/<uuid:pk>/", gone, name="agent-run-detail"),
    path(
        "agent-decision/",
        AgentDecisionViewSet.as_view({"get": "list"}),
        name="agent-decision-list",
    ),
    path(
        "agent-decision/<uuid:pk>/",
        AgentDecisionViewSet.as_view({"get": "retrieve"}),
        name="agent-decision-detail",
    ),
    path("human-review/", gone, name="human-review-list"),
    path("human-review/<uuid:pk>/", gone, name="human-review-detail"),
    path(
        "divergence/",
        DivergenceViewSet.as_view({"get": "list"}),
        name="divergence-list",
    ),
    path(
        "divergence/<uuid:pk>/",
        DivergenceViewSet.as_view({"get": "retrieve"}),
        name="divergence-detail",
    ),
]
