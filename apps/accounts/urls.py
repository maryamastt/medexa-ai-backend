from django.urls import path

from apps.accounts.views import (
    FacilityViewSet,
    MeView,
    OrganizationViewSet,
    SigninView,
    SignupView,
)
from apps.claims.views import PatientViewSet

organization_list = OrganizationViewSet.as_view({"get": "list", "post": "create"})
organization_detail = OrganizationViewSet.as_view(
    {"get": "retrieve", "patch": "partial_update"}
)

facility_list = FacilityViewSet.as_view({"get": "list", "post": "create"})
facility_detail = FacilityViewSet.as_view({"get": "retrieve", "patch": "partial_update"})

patient_list = PatientViewSet.as_view({"get": "list", "post": "create"})
patient_detail = PatientViewSet.as_view({"get": "retrieve", "patch": "partial_update"})

urlpatterns = [
    path("", organization_list, name="organization-list"),
    path("<int:pk>/", organization_detail, name="organization-detail"),
    path("<int:org_id>/facility/", facility_list, name="facility-list"),
    path(
        "<int:org_id>/facility/<int:pk>/",
        facility_detail,
        name="facility-detail",
    ),
    path(
        "<int:org_id>/facility/<int:facility_id>/patient/",
        patient_list,
        name="patient-list",
    ),
    path(
        "<int:org_id>/facility/<int:facility_id>/patient/<int:pk>/",
        patient_detail,
        name="patient-detail",
    ),
]

me_urlpatterns = [
    path("", MeView.as_view(), name="me"),
]

auth_urlpatterns = [
    path("signup/", SignupView.as_view(), name="auth-signup"),
    path("signin/", SigninView.as_view(), name="auth-signin"),
]
