from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.claims.views import (
    ClaimViewSet,
    PatientViewSet,
    PayerViewSet,
)

router = DefaultRouter()
router.register("patients", PatientViewSet, basename="patient")
router.register("payers", PayerViewSet, basename="payer")
router.register("claims", ClaimViewSet, basename="claim")
router.register("cases", ClaimViewSet, basename="case")

urlpatterns = [
    path("", include(router.urls)),
]

# Inbox deleted (no target-schema equivalent).
inbox_urlpatterns = []
