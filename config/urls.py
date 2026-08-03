from django.contrib import admin
from django.urls import include, path
from django.views.generic import RedirectView
from drf_spectacular.views import (
    SpectacularAPIView,
    SpectacularRedocView,
    SpectacularSwaggerView,
)

urlpatterns = [
    path(
        "",
        RedirectView.as_view(pattern_name="swagger-ui", permanent=False),
        name="root",
    ),
    path("admin/", admin.site.urls),
    path("api/", include("config.api_urls")),
    # Deterministic Eligibility Agent mock API (/health/ and /api/v1/eligibility/).
    path("", include("eligibility.urls")),
    # OpenAPI / Swagger
    path("api/schema/", SpectacularAPIView.as_view(), name="schema"),
    path(
        "api/docs/",
        SpectacularSwaggerView.as_view(url_name="schema"),
        name="swagger-ui",
    ),
    path(
        "api/redoc/",
        SpectacularRedocView.as_view(url_name="schema"),
        name="redoc",
    ),
]
