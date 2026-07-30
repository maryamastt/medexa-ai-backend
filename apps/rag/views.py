from rest_framework import serializers, viewsets

from apps.rag.models import EmbeddingChunk, KnowledgeDocument


class KnowledgeDocumentSerializer(serializers.ModelSerializer):
    class Meta:
        model = KnowledgeDocument
        fields = (
            "id",
            "organization",
            "title",
            "doc_type",
            "source_name",
            "file",
            "raw_text",
            "metadata",
            "is_active",
            "created_at",
        )


class EmbeddingChunkSerializer(serializers.ModelSerializer):
    class Meta:
        model = EmbeddingChunk
        fields = (
            "id",
            "document",
            "chunk_index",
            "chunk_text",
            "embedding_model",
            "metadata",
            "created_at",
        )
        # embedding vector omitted from list responses by default


class KnowledgeDocumentViewSet(viewsets.ModelViewSet):
    queryset = KnowledgeDocument.objects.all()
    serializer_class = KnowledgeDocumentSerializer
    filterset_fields = ("doc_type", "organization", "is_active")
    search_fields = ("title", "source_name")


class EmbeddingChunkViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = EmbeddingChunk.objects.select_related("document")
    serializer_class = EmbeddingChunkSerializer
    filterset_fields = ("document",)
