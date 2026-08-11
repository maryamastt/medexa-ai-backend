from rest_framework import viewsets

from apps.audit.models import AuditEvent
from apps.audit.serializers import AuditEventSerializer


class AuditEventViewSet(viewsets.ReadOnlyModelViewSet):
    """Append-only audit trail — no create/update/delete at the API layer either."""

    queryset = AuditEvent.objects.select_related("case", "reason_category").order_by(
        "-occurred_at"
    )
    serializer_class = AuditEventSerializer
    filterset_fields = ("tenant", "case", "action")
