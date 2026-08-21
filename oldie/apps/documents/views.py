from rest_framework import serializers, viewsets

from apps.documents.models import Document


class DocumentSerializer(serializers.ModelSerializer):
    organization = serializers.UUIDField(source="tenant_id", read_only=True)

    class Meta:
        model = Document
        fields = (
            "id",
            "tenant",
            "organization",
            "blob_key",
            "name",
            "kind",
            "ext",
            "size_bytes",
            "folder",
            "added_at",
        )
        read_only_fields = ("added_at",)


class DocumentViewSet(viewsets.ModelViewSet):
    queryset = Document.objects.select_related("tenant")
    serializer_class = DocumentSerializer
    filterset_fields = ("tenant", "kind", "folder")
    search_fields = ("name", "blob_key")
