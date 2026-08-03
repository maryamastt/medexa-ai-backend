from rest_framework import serializers, viewsets

from apps.audit.models import AuditEvent


class AuditEventSerializer(serializers.ModelSerializer):
    class Meta:
        model = AuditEvent
        fields = (
            "id",
            "organization",
            "actor",
            "actor_type",
            "action",
            "entity_type",
            "entity_id",
            "claim_id",
            "payload",
            "created_at",
        )


class AuditEventViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = AuditEvent.objects.select_related("actor", "organization")
    serializer_class = AuditEventSerializer
    filterset_fields = ("organization", "action", "entity_type", "claim_id", "actor")
    search_fields = ("action", "entity_id", "claim_id")
