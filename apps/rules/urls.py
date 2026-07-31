from django.urls import path

from apps.rules.views import (
    ClaimRuleCitationViewSet,
    RuleCitationViewSet,
    RuleViewSet,
)

rule_list = RuleViewSet.as_view({"get": "list", "post": "create"})
rule_detail = RuleViewSet.as_view(
    {"get": "retrieve", "put": "update", "patch": "partial_update", "delete": "destroy"}
)
rule_publish = RuleViewSet.as_view({"post": "publish"})
rule_retire = RuleViewSet.as_view({"post": "retire"})
rule_activate = RuleViewSet.as_view({"post": "activate"})
rule_decline = RuleViewSet.as_view({"post": "decline"})
rule_modify = RuleViewSet.as_view({"post": "modify"})
citation_list = RuleCitationViewSet.as_view({"get": "list"})
citation_detail = RuleCitationViewSet.as_view({"get": "retrieve"})
claim_citation_list = ClaimRuleCitationViewSet.as_view({"get": "list"})
claim_citation_detail = ClaimRuleCitationViewSet.as_view({"get": "retrieve"})

urlpatterns = [
    path("", rule_list, name="rule-list"),
    path("publish/", rule_publish, name="rule-publish"),
    path("<int:pk>/", rule_detail, name="rule-detail"),
    path("<int:pk>/retire/", rule_retire, name="rule-retire"),
    path("<int:pk>/activate/", rule_activate, name="rule-activate"),
    path("<int:pk>/decline/", rule_decline, name="rule-decline"),
    path("<int:pk>/modify/", rule_modify, name="rule-modify"),
]

citation_urlpatterns = [
    path("", citation_list, name="rule-citation-list"),
    path("<int:citation_id>/", citation_detail, name="rule-citation-detail"),
]

claim_citation_urlpatterns = [
    path("rule-citation/", claim_citation_list, name="claim-rule-citation-list"),
    path(
        "rule-citation/<int:citation_id>/",
        claim_citation_detail,
        name="claim-rule-citation-detail",
    ),
]
