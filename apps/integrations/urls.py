from django.urls import path

from apps.integrations.edch.api import (
    ClaimSubmissionStatusView,
    ClaimSubmissionView,
    EligibilityCoverageResponseView,
    EligibilityEnquiryStatusView,
    EligibilityEnquiryView,
    PriorRequestStatusView,
    PriorRequestView,
)
from apps.integrations.edch.transport.views import EdchWebhookView

urlpatterns = [
    path("edch/webhook/", EdchWebhookView.as_view(), name="edch-webhook"),
    path(
        "edch/eligibility/",
        EligibilityEnquiryView.as_view(),
        name="edch-eligibility-enquiry",
    ),
    path(
        "edch/eligibility/status/<str:operation_id>/",
        EligibilityEnquiryStatusView.as_view(),
        name="edch-eligibility-enquiry-status",
    ),
    path(
        "edch/eligibility/<uuid:check_id>/response/",
        EligibilityCoverageResponseView.as_view(),
        name="edch-eligibility-coverage-response",
    ),
    path(
        "edch/prior-request/",
        PriorRequestView.as_view(),
        name="edch-prior-request",
    ),
    path(
        "edch/prior-request/status/<str:operation_id>/",
        PriorRequestStatusView.as_view(),
        name="edch-prior-request-status",
    ),
    path(
        "edch/claim-submission/",
        ClaimSubmissionView.as_view(),
        name="edch-claim-submission",
    ),
    path(
        "edch/claim-submission/status/<str:operation_id>/",
        ClaimSubmissionStatusView.as_view(),
        name="edch-claim-submission-status",
    ),
]
