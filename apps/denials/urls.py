from django.urls import path

from apps.denials.views import (
    DenialDetailView,
    DenialFromHandoffView,
    DenialListView,
    DenialResolveView,
)

urlpatterns = [
    path("", DenialListView.as_view(), name="denial-list"),
    path("from-handoff/", DenialFromHandoffView.as_view(), name="denial-from-handoff"),
    path("<int:pk>/resolve/", DenialResolveView.as_view(), name="denial-resolve"),
    path("<int:pk>/", DenialDetailView.as_view(), name="denial-detail"),
]
