from django.urls import path

from apps.reconciliation.views import (
    ReconciliationDetailView,
    ReconciliationFlagVarianceView,
    ReconciliationPostPaymentView,
    ReconciliationRunView,
)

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
]
