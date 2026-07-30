from django.urls import path

from apps.reconciliation.views import ReconciliationRunView

urlpatterns = [
    path(
        "reconciliation/run/",
        ReconciliationRunView.as_view(),
        name="reconciliation-run",
    ),
]
