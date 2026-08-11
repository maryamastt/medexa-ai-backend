from django.urls import path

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
