from django.urls import path

from apps.denials.views import DenialListView, DenialResolveView

urlpatterns = [
    path("", DenialListView.as_view(), name="denial-list"),
    path("<uuid:pk>/resolve/", DenialResolveView.as_view(), name="denial-resolve"),
]
