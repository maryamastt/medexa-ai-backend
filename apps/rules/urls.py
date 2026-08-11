from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.rules.views import ClaimRuleCitationViewSet, RuleViewSet

router = DefaultRouter()
router.register("rule", RuleViewSet, basename="rule")

urlpatterns = [path("", include(router.urls))]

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
