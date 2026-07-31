from rest_framework import serializers

from .models import Encounter


class EncounterSerializer(serializers.ModelSerializer):
    display_code = serializers.CharField(read_only=True)

    class Meta:
        model = Encounter
        fields = [
            "id", "display_code", "patient_id", "clinician_id", "clinic_id", "status",
            "primary_language_hint", "started_at", "ended_at",
            "created_at", "updated_at",
        ]
        read_only_fields = [
            "id", "display_code", "status", "started_at", "ended_at", "created_at", "updated_at",
        ]


class EncounterStatusUpdateSerializer(serializers.Serializer):
    status = serializers.ChoiceField(choices=Encounter.Status.choices)
