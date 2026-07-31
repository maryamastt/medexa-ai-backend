from rest_framework import serializers

from apps.ambient_listening.ambient_listening.display_codes import FlexiblePrimaryKeyRelatedField
from apps.encounters.models import Encounter

from .models import AudioSegment, AudioSession


class AudioSessionSerializer(serializers.ModelSerializer):
    display_code = serializers.CharField(read_only=True)
    encounter = FlexiblePrimaryKeyRelatedField(queryset=Encounter.objects.all())

    class Meta:
        model = AudioSession
        fields = [
            "id", "display_code", "encounter", "status", "device_info",
            "started_at", "ended_at", "updated_at",
        ]
        read_only_fields = ["id", "display_code", "started_at", "ended_at", "updated_at"]


class AudioSessionStatusUpdateSerializer(serializers.Serializer):
    status = serializers.ChoiceField(choices=AudioSession.Status.choices)


class AudioSegmentSerializer(serializers.ModelSerializer):
    display_code = serializers.CharField(read_only=True)
    audio_session = FlexiblePrimaryKeyRelatedField(queryset=AudioSession.objects.all())

    class Meta:
        model = AudioSegment
        fields = [
            "id", "display_code", "audio_session", "sequence_number", "storage_path",
            "start_offset_ms", "end_offset_ms", "duration_ms",
            "upload_status", "checksum", "created_at",
        ]
        read_only_fields = [
            "id", "display_code", "sequence_number", "storage_path",
            "upload_status", "checksum", "created_at",
        ]
