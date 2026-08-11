from django.urls import path

from apps.eligibility.views import EligibilityCheckViewSet

# Mounted under claim/<id>/ and case/<id>/ in config/api_urls.py.
claim_scoped_urlpatterns = [
    path(
        "eligibility/",
        EligibilityCheckViewSet.as_view({"get": "list"}),
        name="eligibility-list",
    ),
    path(
        "eligibility/run/",
        EligibilityCheckViewSet.as_view({"post": "run_check"}),
        name="eligibility-run",
    ),
    path(
        "eligibility/<uuid:pk>/",
        EligibilityCheckViewSet.as_view({"get": "retrieve"}),
        name="eligibility-detail",
    ),
]

# Mounted at API root ("") too — no unscoped eligibility routes today.
urlpatterns = []
