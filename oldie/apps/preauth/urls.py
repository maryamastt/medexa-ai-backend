from django.urls import path

from apps.preauth.views import PreAuthRequestViewSet

# Mounted under claim/<id>/ and case/<id>/ in config/api_urls.py.
urlpatterns = [
    path(
        "preauth/",
        PreAuthRequestViewSet.as_view({"get": "list"}),
        name="preauth-list",
    ),
    path(
        "preauth/run/",
        PreAuthRequestViewSet.as_view({"post": "run_check"}),
        name="preauth-run",
    ),
    path(
        "preauth/submit/",
        PreAuthRequestViewSet.as_view({"post": "submit"}),
        name="preauth-submit",
    ),
    path(
        "preauth/<uuid:pk>/",
        PreAuthRequestViewSet.as_view({"get": "retrieve"}),
        name="preauth-detail",
    ),
    path(
        "preauth/<uuid:pk>/auth-status/",
        PreAuthRequestViewSet.as_view({"post": "auth_status", "patch": "auth_status"}),
        name="preauth-auth-status",
    ),
]
