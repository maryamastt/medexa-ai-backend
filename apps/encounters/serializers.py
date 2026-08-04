from django.contrib.auth import get_user_model
from django.db import transaction
from django.utils import timezone
from rest_framework import serializers

from apps.accounts.models import Facility, Organization
from apps.audit.models import AuditEvent
from apps.encounters.models import ClinicalFact, Encounter, EncounterSession, ProposedCode

User = get_user_model()


class ProposedCodeSerializer(serializers.ModelSerializer):
    class Meta:
        model = ProposedCode
        fields = (
            "id",
            "code_system",
            "code",
            "description",
            "evidence_text",
            "start_time",
            "end_time",
            "confidence",
            "proposed_by",
            "status",
        )


class ProposedCodeWriteSerializer(serializers.Serializer):
    code_system = serializers.ChoiceField(choices=ProposedCode.CodeSystem.choices)
    code = serializers.CharField(max_length=32)
    description = serializers.CharField(required=False, allow_blank=True, default="")
    evidence_text = serializers.CharField(required=False, allow_blank=True, default="")
    start_time = serializers.CharField(required=False, allow_blank=True, default="")
    end_time = serializers.CharField(required=False, allow_blank=True, default="")
    confidence = serializers.FloatField(required=False, default=0.0, min_value=0.0, max_value=1.0)
    status = serializers.ChoiceField(
        choices=ProposedCode.Status.choices,
        required=False,
        default=ProposedCode.Status.PROPOSED,
    )
    proposed_by = serializers.CharField(required=False, allow_blank=True, max_length=64, default="system")


class ClinicalFactWriteSerializer(serializers.Serializer):
    fact_type = serializers.ChoiceField(choices=ClinicalFact.FactType.choices)
    text = serializers.CharField()
    evidence_span = serializers.CharField(required=False, allow_blank=True, default="")
    confidence = serializers.FloatField(required=False, default=0.0, min_value=0.0, max_value=1.0)
    source = serializers.CharField(required=False, allow_blank=True, max_length=64, default="nlp")


class ProposeCodesRequestSerializer(serializers.Serializer):
    """Bulk propose ICD/CPT codes (and optional clinical facts) for an encounter."""

    codes = ProposedCodeWriteSerializer(many=True)
    facts = ClinicalFactWriteSerializer(many=True, required=False, default=list)
    replace = serializers.BooleanField(required=False, default=False)

    def validate_codes(self, value):
        if not value:
            raise serializers.ValidationError("At least one proposed code is required.")
        return value


class EncounterSerializer(serializers.ModelSerializer):
    """
    Aligned with ijaza-fe /new-medexa recording view:
    patient strip + transcript + live ICD/CPT codes with timestamps.
    """

    codes = ProposedCodeWriteSerializer(many=True, write_only=True, required=False)
    proposed_codes = ProposedCodeSerializer(many=True, read_only=True)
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
            "care_setting",
            "encounter_date",
            "started_at",
            "ended_at",
            "status",
            "transcript",
            "transcript_segments",
            "soap_note",
            "chief_complaint",
            "preauth_ref",
            "nphies_status",
            "codes",
            "proposed_codes",
            "created_at",
            "updated_at",
        )
        read_only_fields = ("status", "created_at", "updated_at")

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
            "emirate": obj.facility.emirate,
        }

    def validate(self, attrs):
        if self.instance is not None:
            return attrs

        patient = attrs.get("patient")
        if patient is None:
            raise serializers.ValidationError({"patient": "This field is required."})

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
        clinician = validated_data.get("clinician")
        if not clinician:
            if request and getattr(request, "user", None) and request.user.is_authenticated:
                clinician = request.user
            else:
                clinician, _ = User.objects.get_or_create(
                    email="system.clinician@medexa.local",
                    defaults={
                        "full_name": "System Clinician",
                        "role": User.Role.CLINICIAN,
                        "cognito_sub": "system-clinician",
                    },
                )
            validated_data["clinician"] = clinician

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
                proposed_by=item.get("proposed_by") or "frontend",
                status=item.get("status", ProposedCode.Status.PROPOSED),
            )

        if encounter.transcript or encounter.started_at or encounter.ended_at:
            duration = 0
            if encounter.started_at and encounter.ended_at:
                duration = max(
                    int((encounter.ended_at - encounter.started_at).total_seconds()), 0
                )
            EncounterSession.objects.create(
                encounter=encounter,
                session_key="session-1",
                transcript_text=encounter.transcript,
                status=EncounterSession.Status.COMPLETED,
                started_at=encounter.started_at,
                ended_at=encounter.ended_at,
                duration_seconds=duration,
            )

        AuditEvent.objects.create(
            organization=encounter.organization,
            actor=clinician if isinstance(clinician, User) else None,
            action="encounter.created",
            entity_type="Encounter",
            entity_id=str(encounter.id),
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
            # Align with propose-codes replace: keep confirmed/rejected; replace open proposals.
            instance.proposed_codes.filter(status=ProposedCode.Status.PROPOSED).delete()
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
                    proposed_by=item.get("proposed_by") or "frontend",
                    status=item.get("status", ProposedCode.Status.PROPOSED),
                )
            instance.status = Encounter.Status.CODES_PROPOSED
        instance.save()
        return instance
