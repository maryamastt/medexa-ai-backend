from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.eligibility.views import EligibilityCheckViewSet

router = DefaultRouter()
router.register("eligibility-checks", EligibilityCheckViewSet)

urlpatterns = [path("", include(router.urls))]

# Nested under /api/claim/<claim_id>/ (list + run + detail)
eligibility_list = EligibilityCheckViewSet.as_view({"get": "list"})
eligibility_detail = EligibilityCheckViewSet.as_view({"get": "retrieve"})
eligibility_run = EligibilityCheckViewSet.as_view({"post": "run_check"})

claim_scoped_urlpatterns = [
    path("eligibility/", eligibility_list, name="eligibility-list"),
    path("eligibility/run/", eligibility_run, name="eligibility-run"),
    path("eligibility/<int:pk>/", eligibility_detail, name="eligibility-detail"),
]
# Alias for master claim-room includes
claim_urlpatterns = claim_scoped_urlpatterns
