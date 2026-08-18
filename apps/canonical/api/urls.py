from django.urls import path

from apps.canonical.api.audit_views import AuditEventCreateView, ProvenanceCreateView
from apps.canonical.api.claim_views import ClaimCreateView, ClaimResponseCreateView
from apps.canonical.api.eligibility_views import (
    CoverageEligibilityRequestCreateView,
    CoverageEligibilityResponseCreateView,
)
from apps.canonical.api.encounter_views import (
    EncounterDetailView,
    EncounterListCreateView,
)
from apps.canonical.api.eob_views import (
    ExplanationOfBenefitCreateView,
    PaymentReconciliationCreateView,
)
from apps.canonical.api.views import (
    CoverageDetailView,
    CoverageListCreateView,
    PatientDetailView,
    PatientListCreateView,
    PatientLookupView,
    PatientReidentifyView,
)

urlpatterns = [
    path("patients/lookup/", PatientLookupView.as_view(), name="canonical-patient-lookup"),
    path(
        "patients/<str:patient_id>/reidentify/",
        PatientReidentifyView.as_view(),
        name="canonical-patient-reidentify",
    ),
    path(
        "patients/<str:patient_id>/",
        PatientDetailView.as_view(),
        name="canonical-patient-detail",
    ),
    path("patients/", PatientListCreateView.as_view(), name="canonical-patient-list"),
    path(
        "coverages/<str:coverage_id>/",
        CoverageDetailView.as_view(),
        name="canonical-coverage-detail",
    ),
    path("coverages/", CoverageListCreateView.as_view(), name="canonical-coverage-list"),
    path(
        "encounters/<str:encounter_id>/",
        EncounterDetailView.as_view(),
        name="canonical-encounter-detail",
    ),
    path(
        "encounters/",
        EncounterListCreateView.as_view(),
        name="canonical-encounter-list",
    ),
    path("claims/", ClaimCreateView.as_view(), name="canonical-claim-create"),
    path(
        "claim-responses/",
        ClaimResponseCreateView.as_view(),
        name="canonical-claim-response-create",
    ),
    path(
        "coverage-eligibility-requests/",
        CoverageEligibilityRequestCreateView.as_view(),
        name="canonical-eligibility-request-create",
    ),
    path(
        "coverage-eligibility-responses/",
        CoverageEligibilityResponseCreateView.as_view(),
        name="canonical-eligibility-response-create",
    ),
    path(
        "explanation-of-benefits/",
        ExplanationOfBenefitCreateView.as_view(),
        name="canonical-eob-create",
    ),
    path(
        "payment-reconciliations/",
        PaymentReconciliationCreateView.as_view(),
        name="canonical-payment-reconciliation-create",
    ),
    path(
        "audit-events/",
        AuditEventCreateView.as_view(),
        name="canonical-audit-create",
    ),
    path(
        "provenances/",
        ProvenanceCreateView.as_view(),
        name="canonical-provenance-create",
    ),
]
