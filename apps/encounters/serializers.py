from django.db import transaction
from django.utils import timezone
from rest_framework import serializers

from apps.accounts.models import Facility, Organization, User
from apps.audit.services import log_event
from apps.common.nesting import get_current_user
from apps.encounters.models import (
    AttestedCode,
    ClinicalFact,
    Encounter,
    EncounterSession,
    ProposedCode,
)


class ProposedCodeSerializer(serializers.ModelSerializer):
    class Meta:
        model = ProposedCode
        fields = (
            "id",
            "encounter",
            "code_system",
            "code",
            "description",
            "evidence_text",
            "start_time",
            "end_time",
            "confidence",
            "proposed_by",
            "created_at",
        )
        read_only_fields = ("encounter",)


class ProposedCodeWriteSerializer(serializers.Serializer):
    code_system = serializers.ChoiceField(choices=ProposedCode.CodeSystem.choices)
    code = serializers.CharField(max_length=32)
    description = serializers.CharField(required=False, allow_blank=True, default="")
    evidence_text = serializers.CharField(required=False, allow_blank=True, default="")
    start_time = serializers.CharField(required=False, allow_blank=True, default="")
    end_time = serializers.CharField(required=False, allow_blank=True, default="")
    confidence = serializers.FloatField(required=False, default=0.0)
    proposed_by = serializers.CharField(required=False, default="system")


class ClinicalFactSerializer(serializers.ModelSerializer):
    class Meta:
        model = ClinicalFact
        fields = (
            "id",
            "encounter",
            "fact_type",
            "text",
            "evidence_span",
            "confidence",
            "source",
            "created_at",
        )
        read_only_fields = ("encounter",)


class ClinicalFactWriteSerializer(serializers.Serializer):
    fact_type = serializers.ChoiceField(choices=ClinicalFact.FactType.choices)
    text = serializers.CharField()
    evidence_span = serializers.CharField(required=False, allow_blank=True, default="")
    confidence = serializers.FloatField(required=False, default=0.0)
    source = serializers.CharField(required=False, default="nlp")


class AttestedCodeSerializer(serializers.ModelSerializer):
    class Meta:
        model = AttestedCode
        fields = (
            "id",
            "encounter",
            "proposed_code",
            "clinician",
            "code_system",
            "code",
            "description",
            "status",
            "attested_at",
            "created_at",
        )
        read_only_fields = ("encounter", "clinician", "attested_at")


class AttestItemSerializer(serializers.Serializer):
    proposed_code_id = serializers.IntegerField(required=False)
    proposed_code = serializers.IntegerField(required=False)
    code_system = serializers.ChoiceField(
        choices=ProposedCode.CodeSystem.choices, required=False
    )
    code = serializers.CharField(required=False, max_length=32)
    description = serializers.CharField(required=False, allow_blank=True)
    status = serializers.ChoiceField(
        choices=AttestedCode.Status.choices, default=AttestedCode.Status.ACCEPTED
    )


class ProposeCodesSerializer(serializers.Serializer):
    codes = ProposedCodeWriteSerializer(many=True)
    facts = ClinicalFactWriteSerializer(many=True, required=False)
    replace = serializers.BooleanField(default=False)


class AttestCodesSerializer(serializers.Serializer):
    items = AttestItemSerializer(many=True)


class EncounterSerializer(serializers.ModelSerializer):
    """
    Aligned with ijaza-fe /new-medexa recording view:
    patient strip + transcript + live ICD/CPT codes with timestamps.
    """

    codes = ProposedCodeWriteSerializer(many=True, write_only=True, required=False)
    proposed_codes = ProposedCodeSerializer(many=True, read_only=True)
    attested_codes = AttestedCodeSerializer(many=True, read_only=True)
    patient_detail = serializers.SerializerMethodField()
    facility_detail = serializers.SerializerMethodField()
    clinician = serializers.PrimaryKeyRelatedField(
        queryset=User.objects.all(), required=False, allow_null=True
    )
    organization = serializers.PrimaryKeyRelatedField(
        queryset=Organization.objects.all(), required=False
    )
    facility = serializers.PrimaryKeyRelatedField(
        queryset=Facility.objects.all(), required=False, allow_null=True
    )
    patient = serializers.PrimaryKeyRelatedField(read_only=True)
    encounter_date = serializers.DateTimeField(required=False)

    class Meta:
        model = Encounter
        fields = (
            "id",
            "organization",
            "facility",
            "facility_detail",
            "patient",
            "patient_detail",
            "clinician",
            "encounter_date",
            "started_at",
            "ended_at",
            "status",
            "transcript",
            "soap_note",
            "chief_complaint",
            "codes",
            "proposed_codes",
            "attested_codes",
            "created_at",
            "updated_at",
        )
        read_only_fields = ("status", "patient", "created_at", "updated_at")

    def get_patient_detail(self, obj):
        from apps.claims.serializers import PatientSerializer

        ps = PatientSerializer(obj.patient)
        data = ps.data
        return {
            "id": data["id"],
            "full_name": data["full_name"],
            "mrn": data["mrn"],
            "age_sex": data["age_sex"],
            "gender": data["gender"],
            "payer": data.get("payer_detail"),
        }

    def get_facility_detail(self, obj):
        if not obj.facility_id:
            return None
        return {
            "id": obj.facility_id,
            "name": obj.facility.name,
            "code": obj.facility.code,
        }

    def validate(self, attrs):
        if self.instance is not None:
            return attrs

        patient = self.context.get("patient")
        if patient is None:
            raise serializers.ValidationError({"patient": "Patient context required."})

        facility = attrs.get("facility") or patient.facility
        if facility is None:
            raise serializers.ValidationError(
                {
                    "facility": (
                        "Facility is required. Set patient.facility or pass facility."
                    )
                }
            )
        attrs["facility"] = facility
        organization = attrs.get("organization") or patient.organization
        attrs["organization"] = organization
        attrs["patient"] = patient

        if facility.organization_id != organization.id:
            raise serializers.ValidationError(
                {"facility": "Facility must belong to the encounter organization."}
            )
        if patient.organization_id != organization.id:
            raise serializers.ValidationError(
                {"patient": "Patient must belong to the encounter organization."}
            )
        return attrs

    @transaction.atomic
    def create(self, validated_data):
        codes_data = validated_data.pop("codes", [])
        request = self.context.get("request")
        profile = get_current_user(request)

        if not validated_data.get("clinician"):
            if profile is None:
                from django.contrib.auth import get_user_model

                UserModel = get_user_model()
                profile, _ = UserModel.objects.get_or_create(
                    email="system.clinician@medexa.local",
                    defaults={
                        "full_name": "System Clinician",
                        "role": User.Role.CLINICIAN,
                        "auth_provider": User.AuthProvider.LOCAL,
                    },
                )
                if not profile.has_usable_password():
                    profile.set_unusable_password()
                    profile.save(update_fields=["password"])
            validated_data["clinician"] = profile

        started_at = validated_data.get("started_at")
        if not validated_data.get("encounter_date"):
            validated_data["encounter_date"] = started_at or timezone.now()

        if codes_data:
            validated_data["status"] = Encounter.Status.CODES_PROPOSED
        elif validated_data.get("transcript"):
            validated_data["status"] = Encounter.Status.TRANSCRIBED
        else:
            validated_data["status"] = Encounter.Status.IN_PROGRESS

        encounter = Encounter.objects.create(**validated_data)

        for item in codes_data:
            ProposedCode.objects.create(
                encounter=encounter,
                code_system=item["code_system"],
                code=item["code"],
                description=item.get("description", ""),
                evidence_text=item.get("evidence_text", ""),
                start_time=item.get("start_time", ""),
                end_time=item.get("end_time", ""),
                confidence=item.get("confidence", 0.0),
                proposed_by="frontend",
            )

        if encounter.transcript or encounter.started_at or encounter.ended_at:
            duration = 0
            if encounter.started_at and encounter.ended_at:
                duration = max(
                    int((encounter.ended_at - encounter.started_at).total_seconds()), 0
                )
            EncounterSession.objects.create(
                encounter=encounter,
                transcript_text=encounter.transcript,
                status=EncounterSession.Status.COMPLETED,
                started_at=encounter.started_at,
                ended_at=encounter.ended_at,
                duration_seconds=duration,
            )

        log_event(
            action="encounter.created",
            entity_type="Encounter",
            entity_id=str(encounter.id),
            organization=encounter.organization,
            actor=profile,
            payload={
                "patient_id": encounter.patient_id,
                "facility_id": encounter.facility_id,
                "proposed_code_count": len(codes_data),
            },
        )
        return encounter

    @transaction.atomic
    def update(self, instance, validated_data):
        codes_data = validated_data.pop("codes", None)
        for attr, value in validated_data.items():
            setattr(instance, attr, value)
        if codes_data is not None:
            instance.proposed_codes.all().delete()
            for item in codes_data:
                ProposedCode.objects.create(
                    encounter=instance,
                    code_system=item["code_system"],
                    code=item["code"],
                    description=item.get("description", ""),
                    evidence_text=item.get("evidence_text", ""),
                    start_time=item.get("start_time", ""),
                    end_time=item.get("end_time", ""),
                    confidence=item.get("confidence", 0.0),
                    proposed_by="frontend",
                )
            instance.status = Encounter.Status.CODES_PROPOSED
        instance.save()
        return instance
