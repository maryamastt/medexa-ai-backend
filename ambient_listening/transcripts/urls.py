from django.urls import path

from .views import TranscribeAudioSegmentView, TranscriptSegmentListCreateView

urlpatterns = [
    path("audio-segments/<str:id>/transcribe/", TranscribeAudioSegmentView.as_view(), name="transcribe-audio-segment"),
    path("transcript-segments/", TranscriptSegmentListCreateView.as_view(), name="transcript-segment-list-create"),
]
