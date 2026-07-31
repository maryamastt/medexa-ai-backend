from rest_framework import serializers

from apps.ambient_listening.ambient_listening.display_codes import FlexiblePrimaryKeyRelatedField
from apps.ambient_listening.audio.models import AudioSegment

from .models import TranscriptSegment


class TranscriptSegmentSerializer(serializers.ModelSerializer):
    display_code = serializers.CharField(read_only=True)
    audio_segment = FlexiblePrimaryKeyRelatedField(queryset=AudioSegment.objects.all())

    class Meta:
        model = TranscriptSegment
        fields = [
            "id", "display_code", "audio_segment", "text", "language_detected",
            "speaker_label", "asr_confidence", "model_version", "created_at",
        ]
        read_only_fields = ["id", "display_code", "created_at"]
