from django.urls import path

from apps.denials.views import DenialRunView

urlpatterns = [
    path("denial/run/", DenialRunView.as_view(), name="denial-run"),
]
