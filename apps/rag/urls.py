from django.urls import include, path
from rest_framework.routers import DefaultRouter

from apps.rag.views import EmbeddingChunkViewSet, KnowledgeDocumentViewSet

router = DefaultRouter()
router.register("knowledge-documents", KnowledgeDocumentViewSet, basename="knowledge-document")
router.register("embedding-chunks", EmbeddingChunkViewSet, basename="embedding-chunk")

urlpatterns = [path("", include(router.urls))]
