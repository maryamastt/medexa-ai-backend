from django.urls import path

from apps.rules.views import RuleCitationViewSet, RuleViewSet

rule_list = RuleViewSet.as_view({"get": "list", "post": "create"})
rule_detail = RuleViewSet.as_view(
    {"get": "retrieve", "put": "update", "patch": "partial_update", "delete": "destroy"}
)
citation_list = RuleCitationViewSet.as_view({"get": "list", "post": "create"})
citation_detail = RuleCitationViewSet.as_view(
    {"get": "retrieve", "put": "update", "patch": "partial_update", "delete": "destroy"}
)

urlpatterns = [
    path("", rule_list, name="rule-list"),
    path("<int:pk>/", rule_detail, name="rule-detail"),
]

citation_urlpatterns = [
    path("", citation_list, name="rule-citation-list"),
    path("<int:pk>/", citation_detail, name="rule-citation-detail"),
]
