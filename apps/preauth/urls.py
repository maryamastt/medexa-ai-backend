from django.urls import path

from apps.preauth.views import PreAuthRequestViewSet

preauth_list = PreAuthRequestViewSet.as_view({"get": "list"})
preauth_detail = PreAuthRequestViewSet.as_view({"get": "retrieve"})
preauth_run = PreAuthRequestViewSet.as_view({"post": "run_check"})
preauth_submit = PreAuthRequestViewSet.as_view({"post": "submit"})
preauth_auth_status = PreAuthRequestViewSet.as_view({"patch": "auth_status"})

urlpatterns = [
    path("preauth/", preauth_list, name="preauth-list"),
    path("preauth/run/", preauth_run, name="preauth-run"),
    path("preauth/submit/", preauth_submit, name="preauth-submit"),
    path("preauth/<int:pk>/", preauth_detail, name="preauth-detail"),
    path(
        "preauth/<int:pk>/auth-status/",
        preauth_auth_status,
        name="preauth-auth-status",
    ),
]
