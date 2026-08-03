from rest_framework import serializers

from apps.ambient_listening.ambient_listening.display_codes import FlexiblePrimaryKeyRelatedField
from apps.ambient_listening.clinical_facts.models import ClinicalFact
from apps.encounters.models import Encounter

from .models import SoapNote


class SoapNoteSerializer(serializers.ModelSerializer):
    display_code = serializers.CharField(read_only=True)
    encounter = FlexiblePrimaryKeyRelatedField(queryset=Encounter.objects.all())
    source_clinical_facts = FlexiblePrimaryKeyRelatedField(
        queryset=ClinicalFact.objects.all(), many=True, required=False
    )

    class Meta:
        model = SoapNote
        fields = [
            "id",
            "display_code",
            "encounter",
            "subjective",
            "objective",
            "assessment",
            "plan",
            "generated_subjective",
            "generated_objective",
            "generated_assessment",
            "generated_plan",
            "source_clinical_facts",
            "generated_by",
            "generated_at",
            "last_edited_by",
            "last_edited_at",
            "is_edited",
        ]
        read_only_fields = [
            "id",
            "display_code",
            "encounter",
            "generated_subjective",
            "generated_objective",
            "generated_assessment",
            "generated_plan",
            "source_clinical_facts",
            "generated_by",
            "generated_at",
            "last_edited_by",
            "last_edited_at",
            "is_edited",
        ]


class SoapNoteUpdateSerializer(serializers.Serializer):
    subjective = serializers.CharField(required=False, allow_blank=True)
    objective = serializers.CharField(required=False, allow_blank=True)
    assessment = serializers.CharField(required=False, allow_blank=True)
    plan = serializers.CharField(required=False, allow_blank=True)
    actor = serializers.CharField(required=False, default="system")
