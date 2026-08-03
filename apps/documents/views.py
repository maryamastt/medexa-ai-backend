from rest_framework import serializers, viewsets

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


class DocumentViewSet(viewsets.ModelViewSet):
    queryset = Document.objects.select_related("organization", "claim", "encounter")
    serializer_class = DocumentSerializer
    filterset_fields = ("organization", "claim", "encounter", "kind")

    def perform_create(self, serializer):
        actor = (
            self.request.user
            if getattr(self.request.user, "is_authenticated", False)
            else None
        )
        serializer.save(uploaded_by=actor)
