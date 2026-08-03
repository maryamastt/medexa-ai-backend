from django.urls import path

from apps.claim_submission.views import SubmissionDhpoSubmitView, SubmissionRunView

urlpatterns = [
    path("submission/run/", SubmissionRunView.as_view(), name="submission-run"),
    path(
        "submission/<int:pk>/submit/",
        SubmissionDhpoSubmitView.as_view(),
        name="submission-dhpo-submit",
    ),
]
