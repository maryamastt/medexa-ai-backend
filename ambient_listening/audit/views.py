from ambient_listening.display_codes import resolve_pk
from ambient_listening.response_shapes import enveloped_list
from encounters.models import Encounter
from rest_framework.generics import ListAPIView
from rest_framework.response import Response

from .models import AuditLog
from .serializers import AuditLogSerializer


class AuditLogListView(ListAPIView):
    """Read-only. Audit logs are never created or edited via the API directly."""

    serializer_class = AuditLogSerializer

    def get_queryset(self):
        qs = AuditLog.objects.all()
        encounter_id = self.request.query_params.get("encounter_id")
        if encounter_id:
            qs = qs.filter(encounter_id=resolve_pk(Encounter, encounter_id))
        return qs

    def list(self, request, *args, **kwargs):
        queryset = self.filter_queryset(self.get_queryset())
        data = self.get_serializer(queryset, many=True).data
        encounter_id = request.query_params.get("encounter_id")
        if encounter_id:
            return Response(
                enveloped_list(
                    filter_field="encounter_id",
                    filter_value=encounter_id,
                    resource_name="audit_logs",
                    items=data,
                    strip_fields=("encounter_id",),
                )
            )
        return Response(data)
