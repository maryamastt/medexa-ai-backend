from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.accounts.views import (
    FacilityViewSet,
    MeView,
    OrganizationViewSet,
    WorkspaceSignupView,
)

router = DefaultRouter()
router.register("organizations", OrganizationViewSet, basename="organization")
router.register("facilities", FacilityViewSet, basename="facility")

urlpatterns = [
    path("auth/signup/", WorkspaceSignupView.as_view(), name="workspace-signup"),
    path("auth/me/", MeView.as_view(), name="auth-me"),
    path("", include(router.urls)),
]
