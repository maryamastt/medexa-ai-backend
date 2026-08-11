from rest_framework import serializers, status, viewsets
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.rag.models import EmbeddingChunk, RagEmbedding


class EmbeddingChunkSerializer(serializers.ModelSerializer):
    class Meta:
        model = RagEmbedding
        fields = (
            "id",
            "tenant",
            "source_type",
            "source_id",
            "chunk_text",
            "metadata",
            "created_at",
        )
        read_only_fields = fields


class KnowledgeDocumentViewSet(viewsets.ViewSet):
    """KnowledgeDocument deleted — return empty / 410."""

    def list(self, request, *args, **kwargs):
        return Response([])

    def retrieve(self, request, *args, **kwargs):
        return Response(
            {"detail": "KnowledgeDocument was removed in the schema rewrite."},
            status=status.HTTP_410_GONE,
        )

    def create(self, request, *args, **kwargs):
        return Response(
            {"detail": "KnowledgeDocument was removed in the schema rewrite."},
            status=status.HTTP_410_GONE,
        )


class EmbeddingChunkViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = RagEmbedding.objects.all()
    serializer_class = EmbeddingChunkSerializer
    filterset_fields = ("tenant", "source_type", "source_id")
