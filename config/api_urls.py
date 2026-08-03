from django.urls import include, path

from apps.accounts.urls import auth_urlpatterns, me_urlpatterns
from apps.agents.urls import catalog_urlpatterns, claim_scoped_urlpatterns
from apps.claims.urls import inbox_urlpatterns
from apps.rag.urls import chunk_urlpatterns
from apps.rules.urls import citation_urlpatterns, claim_citation_urlpatterns

# Nested Phase 1 surface — Postman/Swagger compatible (trailing slashes).
urlpatterns = [
    path("auth/", include(auth_urlpatterns)),
    # Tenancy + patients
    path("organization/", include("apps.accounts.urls")),
    # Encounter flow under patient
    path("patient/<int:patient_id>/encounter/", include("apps.encounters.urls")),
    # Claim-scoped agent / eligibility / preauth
    path("claim/<int:claim_id>/", include(claim_scoped_urlpatterns)),
    path("claim/<int:claim_id>/", include("apps.eligibility.urls")),
    path("claim/<int:claim_id>/", include("apps.preauth.urls")),
    path("claim/<int:claim_id>/", include("apps.claim_submission.urls")),
    path("claim/<int:claim_id>/", include("apps.reconciliation.urls")),
    path("claim/<int:claim_id>/", include("apps.denials.urls")),
    path("claim/<int:claim_id>/", include(claim_citation_urlpatterns)),
    # Catalog / cross-cutting
    path("payer/", include("apps.claims.urls")),
    path("inbox/", include(inbox_urlpatterns)),
    path("agent/", include(catalog_urlpatterns)),
    path("rule/", include("apps.rules.urls")),
    path("rule-citation/", include(citation_urlpatterns)),
    path("knowledge-document/", include("apps.rag.urls")),
    path("embedding-chunk/", include(chunk_urlpatterns)),
    path("document/", include("apps.documents.urls")),
    path("audit/", include("apps.audit.urls")),
    path("me/", include(me_urlpatterns)),
    # Ambient Listening foundation APIs
    path("ambient/", include("apps.ambient_listening.urls")),
]
