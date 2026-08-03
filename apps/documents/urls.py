from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.documents.views import DocumentViewSet

router = DefaultRouter()
router.register("documents", DocumentViewSet)

urlpatterns = [path("", include(router.urls))]
