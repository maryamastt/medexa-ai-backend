from django.urls import path

from .views import SoapNoteDetailView, SoapNoteGenerateView

urlpatterns = [
    path(
        "encounters/<str:id>/soap-note/generate/",
        SoapNoteGenerateView.as_view(),
        name="soap-note-generate",
    ),
    path(
        "encounters/<str:id>/soap-note/",
        SoapNoteDetailView.as_view(),
        name="soap-note-detail",
    ),
]
