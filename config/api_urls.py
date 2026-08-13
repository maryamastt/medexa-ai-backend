from django.urls import include, path

from apps.agents.urls import claim_scoped_urlpatterns as agent_claim_scoped
from apps.eligibility.urls import claim_scoped_urlpatterns as eligibility_claim_scoped
from apps.reconciliation.urls import resource_urlpatterns as reconciliation_resources
from apps.reconciliation.urls import worklist_urlpatterns as reconciliation_worklist
from apps.rules.urls import claim_citation_urlpatterns

urlpatterns = [
    # Medexa-API-Specification §5.8 resource API. Listed first so none of its
    # paths can be shadowed by a catch-all below.
    path("", include(reconciliation_resources)),
    path("", include("apps.accounts.urls")),
    path("", include("apps.claims.urls")),
    path("", include("apps.encounters.urls")),
    path("", include("apps.agents.urls")),
    path("", include("apps.eligibility.urls")),
    path("", include("apps.rules.urls")),
    path("", include("apps.rag.urls")),
    path("", include("apps.documents.urls")),
    path("", include("apps.audit.urls")),
    # Case-scoped routes (UUID PKs per LLD)
    path("claim/<uuid:claim_id>/", include(eligibility_claim_scoped)),
    path("claim/<uuid:claim_id>/", include("apps.preauth.urls")),
    path("claim/<uuid:claim_id>/", include("apps.claim_submission.urls")),
    path("claim/<uuid:claim_id>/", include("apps.reconciliation.urls")),
    path("case/<uuid:claim_id>/", include(eligibility_claim_scoped)),
    path("case/<uuid:claim_id>/", include("apps.preauth.urls")),
    path("case/<uuid:claim_id>/", include("apps.claim_submission.urls")),
    path("case/<uuid:claim_id>/", include("apps.reconciliation.urls")),
    path("reconciliation/", include(reconciliation_worklist)),
    path("denials/", include("apps.denials.urls")),
    path("claim/<uuid:claim_id>/", include(agent_claim_scoped)),
    path("claim/<uuid:claim_id>/", include(claim_citation_urlpatterns)),
]
