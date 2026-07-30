from django.urls import path

from .views import AuditEventListView, EligibilityCheckCreateView, health, mock_scenarios


urlpatterns = [
    path("health/", health, name="health"),
    path(
        "api/v1/eligibility/check/",
        EligibilityCheckCreateView.as_view(),
        name="eligibility-check",
    ),
    path(
        "api/v1/eligibility/mock-scenarios/",
        mock_scenarios,
        name="eligibility-mock-scenarios",
    ),
    path(
        "api/v1/eligibility/audit-events/",
        AuditEventListView.as_view(),
        name="eligibility-audit-events",
    ),
]
