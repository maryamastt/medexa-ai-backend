from django.urls import include, path

# Phase 1 surface for ijaza-fe: only these four resources.
urlpatterns = [
    path("", include("apps.accounts.urls")),
    path("", include("apps.claims.urls")),
    path("", include("apps.encounters.urls")),
]
