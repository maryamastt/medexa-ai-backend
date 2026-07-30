from drf_spectacular.utils import extend_schema, extend_schema_view
from rest_framework import serializers, viewsets

from apps.common.nesting import get_profile
from apps.documents.models import Document


class DocumentSerializer(serializers.ModelSerializer):
    class Meta:
        model = Document
        fields = (
            "id",
            "organization",
            "claim",
            "encounter",
            "kind",
            "title",
            "file",
            "uploaded_by",
            "created_at",
        )
        read_only_fields = ("uploaded_by",)


@extend_schema_view(
    list=extend_schema(tags=["document"], summary="List documents"),
    retrieve=extend_schema(tags=["document"], summary="Get document"),
    create=extend_schema(tags=["document"], summary="Upload / create document metadata"),
    partial_update=extend_schema(tags=["document"], summary="Update document"),
    destroy=extend_schema(tags=["document"], summary="Delete document"),
)
class DocumentViewSet(viewsets.ModelViewSet):
    queryset = Document.objects.select_related("organization", "claim", "encounter")
    serializer_class = DocumentSerializer
    filterset_fields = ("organization", "claim", "encounter", "kind")

    def perform_create(self, serializer):
        profile = get_profile(self.request)
        serializer.save(uploaded_by=profile)
