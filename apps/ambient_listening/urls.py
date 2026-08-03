"""Ambient Listening API routes (mounted under /api/ambient/)."""

from django.urls import include, path

from apps.ambient_listening.audit_views import AuditLogListView
from apps.ambient_listening.encounter_views import (
    EncounterDetailView,
    EncounterListCreateView,
    EncounterStatusUpdateView,
)

urlpatterns = [
    path("encounters/", EncounterListCreateView.as_view(), name="ambient-encounter-list-create"),
    path("encounters/<str:id>/", EncounterDetailView.as_view(), name="ambient-encounter-detail"),
    path(
        "encounters/<str:id>/status/",
        EncounterStatusUpdateView.as_view(),
        name="ambient-encounter-status",
    ),
    path("audit-logs/", AuditLogListView.as_view(), name="ambient-audit-log-list"),
    path("", include("apps.ambient_listening.audio.urls")),
    path("", include("apps.ambient_listening.transcripts.urls")),
    path("", include("apps.ambient_listening.clinical_facts.urls")),
    path("", include("apps.ambient_listening.coding.urls")),
    path("", include("apps.ambient_listening.soap_notes.urls")),
]
