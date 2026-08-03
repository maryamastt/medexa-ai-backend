from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.eligibility.views import EligibilityCheckViewSet

router = DefaultRouter()
router.register("eligibility-checks", EligibilityCheckViewSet)

urlpatterns = [path("", include(router.urls))]
