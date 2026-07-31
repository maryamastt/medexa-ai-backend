from rest_framework import serializers

from apps.ambient_listening.ambient_listening.display_codes import FlexiblePrimaryKeyRelatedField
from apps.encounters.models import Encounter
from apps.ambient_listening.transcripts.models import TranscriptSegment

from .models import ClinicalFact


class ClinicalFactSerializer(serializers.ModelSerializer):
    display_code = serializers.CharField(read_only=True)
    encounter = FlexiblePrimaryKeyRelatedField(queryset=Encounter.objects.all())
    transcript_segments = FlexiblePrimaryKeyRelatedField(
        queryset=TranscriptSegment.objects.all(), many=True, required=False
    )

    class Meta:
        model = ClinicalFact
        fields = [
            "id", "display_code", "encounter", "transcript_segments", "fact_text",
            "normalized_text", "negation", "experiencer", "timing", "source_language",
            "extracted_by", "created_at",
        ]
        read_only_fields = ["id", "display_code", "created_at"]
