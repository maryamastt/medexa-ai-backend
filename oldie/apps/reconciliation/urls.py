from django.urls import path

from apps.reconciliation.api_views import (
    CaseReconciliationPostView,
    CaseReconciliationView,
    RemittanceDetailView,
    RemittanceIngestStatusView,
    RemittanceIngestView,
    RemittanceListView,
    VarianceListView,
    VarianceResolveView,
)
from apps.reconciliation.views import (
    ReconciliationDetailView,
    ReconciliationExceptionsView,
    ReconciliationFlagVarianceView,
    ReconciliationPostPaymentView,
    ReconciliationResolveExceptionView,
    ReconciliationResolveVarianceView,
    ReconciliationReviewDecisionView,
    ReconciliationRunView,
    RemittanceWorklistView,
)

# Claim-scoped routes (mounted under claim/<id>/)
urlpatterns = [
    path(
        "reconciliation/",
        ReconciliationDetailView.as_view(),
        name="reconciliation-detail",
    ),
    path(
        "reconciliation/run/",
        ReconciliationRunView.as_view(),
        name="reconciliation-run",
    ),
    path(
        "reconciliation/post-payment/",
        ReconciliationPostPaymentView.as_view(),
        name="reconciliation-post-payment",
    ),
    path(
        "reconciliation/flag-variance/",
        ReconciliationFlagVarianceView.as_view(),
        name="reconciliation-flag-variance",
    ),
    path(
        "reconciliation/review-decision/",
        ReconciliationReviewDecisionView.as_view(),
        name="reconciliation-review-decision",
    ),
    path(
        "reconciliation/resolve-variance/",
        ReconciliationResolveVarianceView.as_view(),
        name="reconciliation-resolve-variance",
    ),
    path(
        "reconciliation/exceptions/",
        ReconciliationExceptionsView.as_view(),
        name="reconciliation-exceptions",
    ),
    path(
        "reconciliation/exceptions/<uuid:exception_id>/resolve/",
        ReconciliationResolveExceptionView.as_view(),
        name="reconciliation-resolve-exception",
    ),
]

# Org worklist (mounted at /api/reconciliation/)
worklist_urlpatterns = [
    path(
        "",
        RemittanceWorklistView.as_view(),
        name="reconciliation-worklist",
    ),
]

# The resource API described by Medexa-API-Specification.pdf §5.8, mounted at
# /api/. These are the addresses external integrators use; the claim-scoped
# routes above are the aggregate the console's own worklist screen reads.
resource_urlpatterns = [
    path("remittances", RemittanceListView.as_view(), name="remittance-list"),
    path("remittances/ingest", RemittanceIngestView.as_view(), name="remittance-ingest"),
    path(
        "remittances/ingest/status/<str:operation_id>",
        RemittanceIngestStatusView.as_view(),
        name="remittance-ingest-status",
    ),
    path(
        "remittances/<uuid:remittance_id>",
        RemittanceDetailView.as_view(),
        name="remittance-detail",
    ),
    path(
        "cases/<str:case_id>/reconciliation",
        CaseReconciliationView.as_view(),
        name="case-reconciliation",
    ),
    path(
        "cases/<str:case_id>/reconciliation/post",
        CaseReconciliationPostView.as_view(),
        name="case-reconciliation-post",
    ),
    path("variances", VarianceListView.as_view(), name="variance-list"),
    path(
        "variances/<uuid:variance_id>/resolve",
        VarianceResolveView.as_view(),
        name="variance-resolve",
    ),
]
