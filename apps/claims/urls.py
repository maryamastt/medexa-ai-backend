from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.claims.views import (
    AttestEncounterView,
    ClaimViewSet,
    GenerateClaimFromEncounterView,
    PatientViewSet,
    PayerViewSet,
)

router = DefaultRouter()
router.register("patients", PatientViewSet, basename="patient")
router.register("payers", PayerViewSet, basename="payer")
router.register("claims", ClaimViewSet, basename="claim")

urlpatterns = [
    path(
        "claims/generate-from-encounter/",
        GenerateClaimFromEncounterView.as_view(),
        name="claim-generate-from-encounter",
    ),
    path(
        "encounters/<int:pk>/attest/",
        AttestEncounterView.as_view(),
        name="encounter-attest",
    ),
    path("", include(router.urls)),
]
