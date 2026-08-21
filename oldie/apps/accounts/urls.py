from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.accounts.views import MeView, TenantViewSet, WorkspaceSignupView

router = DefaultRouter()
router.register("organizations", TenantViewSet, basename="organization")
router.register("tenants", TenantViewSet, basename="tenant")

urlpatterns = [
    path("auth/signup/", WorkspaceSignupView.as_view(), name="workspace-signup"),
    path("auth/me/", MeView.as_view(), name="auth-me"),
    path("", include(router.urls)),
]
