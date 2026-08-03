from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.preauth.views import PreAuthRequestViewSet

router = DefaultRouter()
router.register("preauth-requests", PreAuthRequestViewSet)

urlpatterns = [path("", include(router.urls))]
