from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.rules.views import ClaimRuleCitationViewSet, RuleCitationViewSet, RuleViewSet

router = DefaultRouter()
router.register("rules", RuleViewSet)
router.register("rule-citations", RuleCitationViewSet)

urlpatterns = [path("", include(router.urls))]

claim_citation_list = ClaimRuleCitationViewSet.as_view({"get": "list"})
claim_citation_detail = ClaimRuleCitationViewSet.as_view({"get": "retrieve"})
claim_citation_urlpatterns = [
    path(
        "rule-citation/",
        claim_citation_list,
        name="claim-rule-citation-list",
    ),
    path(
        "rule-citation/<int:citation_id>/",
        claim_citation_detail,
        name="claim-rule-citation-detail",
    ),
]
