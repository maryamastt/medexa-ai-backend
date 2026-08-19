from django.urls import path

from apps.denials.views import DenialListView, DenialResolveView, DenialTransitionView

urlpatterns = [
    path("", DenialListView.as_view(), name="denial-list"),
<<<<<<< Updated upstream
    path("<uuid:pk>/resolve/", DenialResolveView.as_view(), name="denial-resolve"),
    path("<uuid:pk>/transition/", DenialTransitionView.as_view(), name="denial-transition"),
=======
        path("<uuid:pk>/resolve/", DenialResolveView.as_view(), name="denial-resolve"),
>>>>>>> Stashed changes
]
