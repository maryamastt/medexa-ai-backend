from django.urls import path

from .views import EncounterDetailView, EncounterListCreateView, EncounterStatusUpdateView

urlpatterns = [
    path("encounters/", EncounterListCreateView.as_view(), name="encounter-list-create"),
    path("encounters/<str:id>/", EncounterDetailView.as_view(), name="encounter-detail"),
    path("encounters/<str:id>/status/", EncounterStatusUpdateView.as_view(), name="encounter-status"),
]
