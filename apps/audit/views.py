from drf_spectacular.utils import extend_schema, extend_schema_view
from rest_framework import serializers, viewsets

from apps.accounts.permissions import IsAuditorOrAdmin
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


@extend_schema_view(
    list=extend_schema(tags=["audit"], summary="List audit events (read-only)"),
    retrieve=extend_schema(tags=["audit"], summary="Get audit event"),
)
class AuditEventViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = AuditEvent.objects.select_related("actor", "organization")
    serializer_class = AuditEventSerializer
    filterset_fields = ("organization", "action", "entity_type", "claim_id")
    search_fields = ("action", "entity_id", "claim_id")

    def get_permissions(self):
        from django.conf import settings

        if getattr(settings, "AUTH_REQUIRED", False):
            return [IsAuditorOrAdmin()]
        return super().get_permissions()
