"""Encounter serializers — no Facility / ProposedCode / AttestedCode."""

from rest_framework import serializers

from apps.encounters.models import Encounter


class ProposedCodeWriteSerializer(serializers.Serializer):
    code_system = serializers.CharField(max_length=32)
    code = serializers.CharField(max_length=32)
    description = serializers.CharField(required=False, allow_blank=True, default="")
    evidence_text = serializers.CharField(required=False, allow_blank=True, default="")
    start_time = serializers.CharField(required=False, allow_blank=True, default="")
    end_time = serializers.CharField(required=False, allow_blank=True, default="")
    confidence = serializers.FloatField(required=False, default=0.0, min_value=0.0, max_value=1.0)
    status = serializers.CharField(required=False, default="proposed")
    proposed_by = serializers.CharField(required=False, allow_blank=True, max_length=64, default="system")


class ClinicalFactWriteSerializer(serializers.Serializer):
    fact_type = serializers.CharField()
    text = serializers.CharField()
    evidence_span = serializers.CharField(required=False, allow_blank=True, default="")
    confidence = serializers.FloatField(required=False, default=0.0, min_value=0.0, max_value=1.0)
    source = serializers.CharField(required=False, allow_blank=True, max_length=64, default="nlp")


class ProposeCodesRequestSerializer(serializers.Serializer):
    codes = ProposedCodeWriteSerializer(many=True)
    facts = ClinicalFactWriteSerializer(many=True, required=False, default=list)
    replace = serializers.BooleanField(required=False, default=False)


class AttestationItemSerializer(serializers.Serializer):
    proposed_code_id = serializers.CharField(required=False, allow_blank=True, default="")
    code_system = serializers.CharField(required=False, allow_blank=True, default="")
    code = serializers.CharField(max_length=64)
    description = serializers.CharField(required=False, allow_blank=True, default="")
    status = serializers.ChoiceField(
        choices=["accepted", "modified", "rejected"],
        default="accepted",
    )


class AttestEncounterRequestSerializer(serializers.Serializer):
    items = AttestationItemSerializer(many=True, required=False, default=list)
    accept_all = serializers.BooleanField(required=False, default=False)
    code_ids = serializers.ListField(
        child=serializers.CharField(), required=False, default=list
    )
    generate_claim = serializers.BooleanField(required=False, default=False)
    fire_eligibility = serializers.BooleanField(required=False, default=False)


class AttestedDiagnosisSerializer(serializers.Serializer):
    id = serializers.IntegerField(required=False)
    code = serializers.CharField()
    description = serializers.CharField()
    type = serializers.CharField()
    is_primary = serializers.BooleanField()
    ordinal = serializers.IntegerField()


class AttestedServiceOrderSerializer(serializers.Serializer):
    id = serializers.IntegerField(required=False)
    code = serializers.CharField()
    description = serializers.CharField()
    ordered_at = serializers.CharField()
    auth_requirement = serializers.CharField()
    release_state = serializers.CharField()


class AttestEncounterResponseSerializer(serializers.Serializer):
    encounter_id = serializers.IntegerField()
    encounter_status = serializers.CharField()
    note_status = serializers.CharField()
    attested_count = serializers.IntegerField()
    diagnoses = AttestedDiagnosisSerializer(many=True)
    service_orders = AttestedServiceOrderSerializer(many=True)
    case_id = serializers.CharField(required=False, allow_null=True)
    case_ref = serializers.CharField(required=False, allow_null=True)


class EncounterSerializer(serializers.ModelSerializer):
    patient_detail = serializers.SerializerMethodField()
    presenting_complaint = serializers.CharField(required=False, allow_blank=True, write_only=True)
    organization = serializers.UUIDField(source="tenant_id", read_only=True)

    class Meta:
        model = Encounter
        fields = (
            "id",
            "tenant",
            "organization",
            "patient",
            "patient_detail",
            "case",
            "visit",
            "facility_id",
            "clinician_id",
            "encounter_type",
            "start_at",
            "end_at",
            "presenting_complaint",
            "fhir_encounter_id",
            "created_at",
            "updated_at",
        )
        read_only_fields = ("created_at", "updated_at")
        extra_kwargs = {"tenant": {"required": False}}

    def get_patient_detail(self, obj):
        p = obj.patient
        return {
            "id": p.id,
            "full_name": p.get_full_name() or "",
            "mrn": p.mrn,
            "gender": p.gender,
        }

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["presenting_complaint"] = instance.get_presenting_complaint() or ""
        return data

    def create(self, validated_data):
        complaint = validated_data.pop("presenting_complaint", None)
        enc = Encounter(**validated_data)
        if complaint is not None:
            enc.set_presenting_complaint(complaint)
        enc.save()
        return enc

    def update(self, instance, validated_data):
        complaint = validated_data.pop("presenting_complaint", None)
        for attr, value in validated_data.items():
            setattr(instance, attr, value)
        if complaint is not None:
            instance.set_presenting_complaint(complaint)
        instance.save()
        return instance
