from django.urls import path

from apps.claim_submission.views import SubmissionRunView

urlpatterns = [
    path("submission/run/", SubmissionRunView.as_view(), name="submission-run"),
]
