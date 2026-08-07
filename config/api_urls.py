from django.urls import include, path

from apps.agents.urls import claim_scoped_urlpatterns as agent_claim_scoped
from apps.claims.urls import inbox_urlpatterns
from apps.eligibility.urls import claim_scoped_urlpatterns as eligibility_claim_scoped
from apps.reconciliation.urls import worklist_urlpatterns as reconciliation_worklist
from apps.rules.urls import claim_citation_urlpatterns

# Master claims-module flat surface + aarib claim-scoped preauth/inbox + ambient.
urlpatterns = [
    path("", include("apps.accounts.urls")),
    path("", include("apps.claims.urls")),
    path("", include("apps.encounters.urls")),
    path("", include("apps.agents.urls")),
    path("", include("apps.eligibility.urls")),
    path("", include("apps.rules.urls")),
    path("", include("apps.rag.urls")),
    path("", include("apps.documents.urls")),
    path("", include("apps.audit.urls")),
    # Aarib nested claim-scoped eligibility / preauth / human-review / submission
    path("claim/<int:claim_id>/", include(eligibility_claim_scoped)),
    path("claim/<int:claim_id>/", include("apps.preauth.urls")),
    path("claim/<int:claim_id>/", include("apps.claim_submission.urls")),
    path("claim/<int:claim_id>/", include("apps.reconciliation.urls")),
    path("reconciliation/", include(reconciliation_worklist)),
    path("denials/", include("apps.denials.urls")),
    path("claim/<int:claim_id>/", include(agent_claim_scoped)),
    path("claim/<int:claim_id>/", include(claim_citation_urlpatterns)),
    path("inbox/", include(inbox_urlpatterns)),
    # Ambient Listening foundation APIs
    path("ambient/", include("apps.ambient_listening.urls")),
]
