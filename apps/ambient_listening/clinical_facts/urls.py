from django.urls import path

from .views import ClinicalFactListCreateView, ExtractFactsView

urlpatterns = [
    path("transcript-segments/<str:id>/extract-facts/", ExtractFactsView.as_view(), name="extract-facts"),
    path("clinical-facts/", ClinicalFactListCreateView.as_view(), name="clinical-fact-list-create"),
]
