from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.rules.views import RuleCitationViewSet, RuleViewSet

router = DefaultRouter()
router.register("rules", RuleViewSet)
router.register("rule-citations", RuleCitationViewSet)

urlpatterns = [path("", include(router.urls))]
