from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.agents.views import (
    AgentDecisionViewSet,
    AgentRunViewSet,
    AgentViewSet,
    DivergenceViewSet,
    HumanReviewViewSet,
    TrustGraduationViewSet,
)

router = DefaultRouter()
router.register("agents", AgentViewSet)
router.register("agent-runs", AgentRunViewSet)
router.register("agent-decisions", AgentDecisionViewSet)
router.register("human-reviews", HumanReviewViewSet)
router.register("divergences", DivergenceViewSet)
router.register("trust-graduation", TrustGraduationViewSet)

urlpatterns = [path("", include(router.urls))]
