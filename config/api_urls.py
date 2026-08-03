from django.urls import include, path

# Claims Module surface (Abdul-Rafay) + Ambient Listening (master).
urlpatterns = [
    path("", include("apps.accounts.urls")),
    path("", include("apps.claims.urls")),
    path("", include("apps.encounters.urls")),
    # Ambient Listening foundation APIs (preserved from master)
    path("ambient/", include("apps.ambient_listening.urls")),
]
