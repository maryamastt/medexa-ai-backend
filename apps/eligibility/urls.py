from django.urls import path

from apps.eligibility.views import EligibilityCheckViewSet

eligibility_list = EligibilityCheckViewSet.as_view({"get": "list"})
eligibility_detail = EligibilityCheckViewSet.as_view({"get": "retrieve"})
eligibility_run = EligibilityCheckViewSet.as_view({"post": "run_check"})

urlpatterns = [
    path("eligibility/", eligibility_list, name="eligibility-list"),
    path("eligibility/run/", eligibility_run, name="eligibility-run"),
    path("eligibility/<int:pk>/", eligibility_detail, name="eligibility-detail"),
]
