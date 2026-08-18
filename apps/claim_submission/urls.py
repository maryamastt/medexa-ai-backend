"""Group H API — mounted under claim/<id>/ and case/<id>/ in config/api_urls.py.

All API Spec §5.7 Claim Submission operations are wired: assembly/preview
(WP-71/73), scrub (WP-72), submission (WP-75), and resubmission/attempts
(WP-78).
"""
from django.urls import path

from apps.claim_submission.views import (
    ClaimSubmissionAttemptsView,
    ClaimSubmissionPreviewView,
    ClaimSubmissionResubmitView,
    ClaimSubmissionScrubView,
    ClaimSubmissionView,
)

urlpatterns = [
    path(
        "submission/preview/",
        ClaimSubmissionPreviewView.as_view(),
        name="claim-submission-preview",
    ),
    path(
        "submission/scrub/",
        ClaimSubmissionScrubView.as_view(),
        name="claim-submission-scrub",
    ),
    path(
        "submission/resubmit/",
        ClaimSubmissionResubmitView.as_view(),
        name="claim-submission-resubmit",
    ),
    path(
        "submission/attempts/",
        ClaimSubmissionAttemptsView.as_view(),
        name="claim-submission-attempts",
    ),
    path(
        "submission/",
        ClaimSubmissionView.as_view(),
        name="claim-submission",
    ),
]
