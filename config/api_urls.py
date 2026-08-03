from django.urls import include, path

from apps.eligibility.urls import claim_urlpatterns as eligibility_claim_urlpatterns
from apps.rules.urls import claim_citation_urlpatterns

# Claims Module routers plus the existing claim-room/rules surfaces.
urlpatterns = [
    path("", include("apps.accounts.urls")),
    path("", include("apps.claims.urls")),
    path("", include("apps.encounters.urls")),
    path("", include("apps.agents.urls")),
    path("", include("apps.eligibility.urls")),
    path("", include("apps.preauth.urls")),
    path("", include("apps.rules.urls")),
    path("", include("apps.documents.urls")),
    path("", include("apps.rag.urls")),
    path("", include("apps.audit.urls")),
    path("claim/<int:claim_id>/", include(eligibility_claim_urlpatterns)),
    path("claim/<int:claim_id>/", include(claim_citation_urlpatterns)),
    # Ambient Listening foundation APIs (preserved from master)
    path("ambient/", include("apps.ambient_listening.urls")),
]
