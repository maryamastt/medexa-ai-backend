from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.rules.views import (
    ClaimRuleCitationViewSet,
    RuleEvaluateView,
    RuleViewSet,
)

router = DefaultRouter()
router.register("rule", RuleViewSet, basename="rule")

urlpatterns = [
    # Before the router: DefaultRouter generates rule/<pk>/ with a permissive
    # pk pattern, so a router-registered detail route would happily match
    # "evaluate" as a primary key and shadow this endpoint. First match wins in
    # Django URL resolution — the same specific-before-general rule as the
    # exception handler's mapping table.
    path("rule/evaluate/", RuleEvaluateView.as_view(), name="rule-evaluate"),
    path("", include(router.urls)),
]

# Mounted under claim/<id>/ in config/api_urls.py.
claim_citation_urlpatterns = [
    path(
        "rule-citation/",
        ClaimRuleCitationViewSet.as_view({"get": "list"}),
        name="rule-citation-list",
    ),
    path(
        "rule-citation/<uuid:pk>/",
        ClaimRuleCitationViewSet.as_view({"get": "retrieve"}),
        name="rule-citation-detail",
    ),
]