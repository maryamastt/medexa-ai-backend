from rest_framework import serializers
from rest_framework.generics import ListAPIView
from rest_framework.response import Response

from apps.ambient_listening.ambient_listening.display_codes import resolve_pk
from apps.ambient_listening.ambient_listening.response_shapes import enveloped_list
from apps.audit.models import AuditEvent
from apps.encounters.models import Encounter


class AuditLogSerializer(serializers.ModelSerializer):
    """Ambient-shaped read serializer over Medexa AuditEvent."""

    encounter_id = serializers.SerializerMethodField()
    actor = serializers.SerializerMethodField()
    details = serializers.JSONField(source="payload")

    class Meta:
        model = AuditEvent
        fields = ["id", "encounter_id", "action", "actor", "details", "created_at"]
        read_only_fields = fields

    def get_encounter_id(self, obj):
        if obj.encounter_id:
            return obj.encounter_id
        if obj.entity_type == "encounter" and obj.entity_id:
            return obj.entity_id
        return None

    def get_actor(self, obj):
        if obj.actor_id:
            return str(obj.actor_id)
        return (obj.payload or {}).get("actor_label", obj.actor_type or "system")


class AuditLogListView(ListAPIView):
    """Read-only list of Medexa AuditEvent rows for ambient clients."""

    serializer_class = AuditLogSerializer

    def get_queryset(self):
        qs = AuditEvent.objects.all()
        encounter_id = self.request.query_params.get("encounter_id")
        if encounter_id:
            pk = resolve_pk(Encounter, encounter_id)
            qs = qs.filter(encounter_id=pk) | qs.filter(
                entity_type="encounter", entity_id=str(pk)
            )
        return qs.distinct()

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
