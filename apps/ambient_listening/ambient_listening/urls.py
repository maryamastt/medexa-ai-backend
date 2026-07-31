"""
URL configuration for ambient_listening standalone project.
"""

from django.contrib import admin
from django.urls import include, path

urlpatterns = [
    path("admin/", admin.site.urls),
    path("api/", include("apps.ambient_listening.urls")),
]
