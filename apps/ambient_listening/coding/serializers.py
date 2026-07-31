from rest_framework import serializers

from apps.ambient_listening.ambient_listening.display_codes import FlexiblePrimaryKeyRelatedField
from apps.ambient_listening.clinical_facts.models import ClinicalFact
from apps.encounters.models import Encounter

from .models import AttestedCode, ProposedCode


class ProposedCodeSerializer(serializers.ModelSerializer):
    display_code = serializers.CharField(read_only=True)
    encounter = FlexiblePrimaryKeyRelatedField(queryset=Encounter.objects.all())
    clinical_fact = FlexiblePrimaryKeyRelatedField(
        queryset=ClinicalFact.objects.all(), allow_null=True, required=False
    )

    class Meta:
        model = ProposedCode
        fields = [
            "id", "display_code", "encounter", "clinical_fact", "code_system", "code",
            "description", "confidence", "status", "created_at",
        ]
        read_only_fields = ["id", "display_code", "status", "created_at"]


class AttestedCodeSerializer(serializers.ModelSerializer):
    display_code = serializers.CharField(read_only=True)
    encounter = FlexiblePrimaryKeyRelatedField(queryset=Encounter.objects.all())
    proposed_code = FlexiblePrimaryKeyRelatedField(
        queryset=ProposedCode.objects.all(), allow_null=True, required=False
    )

    class Meta:
        model = AttestedCode
        fields = [
            "id", "display_code", "encounter", "proposed_code", "code_system", "code",
            "description", "approved_by", "notes", "decided_at",
        ]
        read_only_fields = ["id", "display_code", "decided_at"]


class CodeDecisionSerializer(serializers.Serializer):
    actor = serializers.CharField()
    notes = serializers.CharField(required=False, allow_blank=True)
