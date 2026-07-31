from django.urls import path

from .views import AudioSegmentListCreateView, AudioSessionCreateView, AudioSessionStatusUpdateView

urlpatterns = [
    path("audio-sessions/", AudioSessionCreateView.as_view(), name="audio-session-create"),
    path("audio-sessions/<str:id>/status/", AudioSessionStatusUpdateView.as_view(), name="audio-session-status"),
    path("audio-sessions/<str:id>/segments/", AudioSegmentListCreateView.as_view(), name="audio-segment-list-create"),
]
