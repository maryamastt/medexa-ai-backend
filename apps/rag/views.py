from drf_spectacular.utils import extend_schema, extend_schema_view
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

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


class SearchStubSerializer(serializers.Serializer):
    query = serializers.CharField()
    limit = serializers.IntegerField(required=False, default=5)


@extend_schema_view(
    list=extend_schema(tags=["rag"], summary="List knowledge documents"),
    retrieve=extend_schema(tags=["rag"], summary="Get knowledge document"),
    create=extend_schema(tags=["rag"], summary="Create knowledge document"),
    partial_update=extend_schema(tags=["rag"], summary="Update knowledge document"),
    destroy=extend_schema(tags=["rag"], summary="Delete knowledge document"),
)
class KnowledgeDocumentViewSet(viewsets.ModelViewSet):
    queryset = KnowledgeDocument.objects.all()
    serializer_class = KnowledgeDocumentSerializer
    filterset_fields = ("doc_type", "organization", "is_active")
    search_fields = ("title", "source_name", "raw_text")

    @extend_schema(
        tags=["rag"],
        summary="Search knowledge documents (stub)",
        request=SearchStubSerializer,
        responses={200: KnowledgeDocumentSerializer(many=True)},
    )
    @action(detail=False, methods=["post"], url_path="search")
    def search(self, request):
        ser = SearchStubSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        query = ser.validated_data["query"]
        limit = ser.validated_data.get("limit", 5)
        qs = self.get_queryset().filter(is_active=True)
        if query:
            qs = qs.filter(raw_text__icontains=query) | qs.filter(
                title__icontains=query
            )
        qs = qs.distinct()[:limit]
        return Response(KnowledgeDocumentSerializer(qs, many=True).data)


@extend_schema_view(
    list=extend_schema(tags=["rag"], summary="List embedding chunks"),
    retrieve=extend_schema(tags=["rag"], summary="Get embedding chunk"),
)
class EmbeddingChunkViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = EmbeddingChunk.objects.select_related("document")
    serializer_class = EmbeddingChunkSerializer
    filterset_fields = ("document",)
