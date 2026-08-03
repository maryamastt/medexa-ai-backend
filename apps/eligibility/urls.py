from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.eligibility.views import EligibilityCheckViewSet

router = DefaultRouter()
router.register("eligibility-checks", EligibilityCheckViewSet)

urlpatterns = [path("", include(router.urls))]

# Compatibility surface used by the claim-room workflow.  It is included under
# /api/claim/<claim_id>/ while the router above remains available at /api/.
eligibility_run = EligibilityCheckViewSet.as_view({"post": "run_check"})
claim_urlpatterns = [
    path("eligibility/run/", eligibility_run, name="eligibility-run"),
]
