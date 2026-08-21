"""
Claim / Case serializers aligned to finalDatabaseStruct.txt (Patient, Case, ServiceLine, Payer).
"""

from datetime import date
from decimal import Decimal

from rest_framework import serializers

from apps.claims.exceptions import EmiratesIdValidationError
from apps.claims.models import (
    Case,
    CaseStatusHistory,
    Claim,
    ClaimLine,
    Coverage,
    Patient,
    Payer,
    ServiceLine,
)
from apps.claims.validators import validate_emirates_id
from apps.common.enums import CoverageStatus


# Back-compat alias used by older imports.
ClaimStatusHistory = CaseStatusHistory


class PayerSerializer(serializers.ModelSerializer):
    code = serializers.CharField(source="payer_code", required=False)

    class Meta:
        model = Payer
        fields = (
            "id",
            "payer_code",
            "code",
            "name",
            "license",
            "type",
            "active",
            "created_at",
            "updated_at",
        )
        read_only_fields = ("created_at", "updated_at")


class PayerBriefSerializer(serializers.ModelSerializer):
    code = serializers.CharField(source="payer_code", read_only=True)

    class Meta:
        model = Payer
        fields = ("id", "code", "name")


class PatientSerializer(serializers.ModelSerializer):
    """Patient strip — encrypted name / emirates_id via helpers; tenant-scoped."""

    full_name = serializers.CharField(required=False, allow_blank=True)
    emirates_id = serializers.CharField(required=False, allow_blank=True, write_only=False)
    phone = serializers.CharField(required=False, allow_blank=True, write_only=True)
    email = serializers.EmailField(source="contact_email", required=False, allow_null=True)
    age = serializers.SerializerMethodField()
    age_sex = serializers.SerializerMethodField()
    organization = serializers.UUIDField(source="tenant_id", read_only=True)
    payer = serializers.PrimaryKeyRelatedField(
        queryset=Payer.objects.all(), write_only=True, required=False, allow_null=True
    )
    payer_code = serializers.CharField(write_only=True, required=False, allow_blank=True)
    member_id = serializers.CharField(write_only=True, required=False, allow_blank=True)
    payer_detail = serializers.SerializerMethodField()

    class Meta:
        model = Patient
        fields = (
            "id",
            "organization",
            "tenant",
            "mrn",
            "full_name",
            "date_of_birth",
            "age",
            "gender",
            "age_sex",
            "emirates_id",
            "phone",
            "email",
            "nationality",
            "source",
            "payer",
            "payer_code",
            "member_id",
            "payer_detail",
            "created_at",
        )
        read_only_fields = ("created_at",)
        extra_kwargs = {"tenant": {"required": False}}

    def get_age(self, obj):
        if not obj.date_of_birth:
            return None
        today = date.today()
        years = today.year - obj.date_of_birth.year
        if (today.month, today.day) < (obj.date_of_birth.month, obj.date_of_birth.day):
            years -= 1
        return years

    def get_age_sex(self, obj):
        age = self.get_age(obj)
        sex = obj.gender or ""
        if age is None:
            return sex
        return f"{age}y/{sex}" if sex else str(age)

    def get_payer_detail(self, obj):
        coverage = (
            obj.coverages.filter(status=CoverageStatus.ACTIVE)
            .select_related("payer")
            .first()
        )
        if not coverage:
            return None
        return {
            "id": coverage.payer_id,
            "code": coverage.payer.code,
            "name": coverage.payer.name,
            "member_id": coverage.get_member_id(),
            "status": coverage.status,
        }

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["full_name"] = instance.get_full_name() or ""
        data["emirates_id"] = instance.get_emirates_id() or ""
        return data

    def validate_emirates_id(self, value):
        try:
            return validate_emirates_id(value or "", required=False)
        except EmiratesIdValidationError as exc:
            raise serializers.ValidationError(str(exc)) from exc

    def create(self, validated_data):
        full_name = validated_data.pop("full_name", "") or ""
        emirates_id = validated_data.pop("emirates_id", "") or ""
        phone = validated_data.pop("phone", None)
        payer = validated_data.pop("payer", None)
        payer_code = (validated_data.pop("payer_code", "") or "").strip().upper()
        member_id = validated_data.pop("member_id", "")

        patient = Patient(**validated_data)
        if full_name:
            patient.set_full_name(full_name)
        else:
            patient.set_full_name("")
        if emirates_id:
            patient.set_emirates_id(emirates_id)
        else:
            patient.set_emirates_id("")
        if phone:
            from apps.common.encryption import encrypt

            patient.contact_phone_enc = encrypt(phone)
        patient.save()

        if payer is None and payer_code:
            payer, _ = Payer.objects.get_or_create(
                payer_code=payer_code,
                defaults={"name": payer_code.title()},
            )

        if payer:
            cov = Coverage(
                tenant=patient.tenant,
                patient=patient,
                payer=payer,
                status=CoverageStatus.ACTIVE,
            )
            cov.set_member_id(member_id or f"MEM-{patient.mrn or patient.pk}")
            cov.save()
        return patient

    def update(self, instance, validated_data):
        full_name = validated_data.pop("full_name", None)
        emirates_id = validated_data.pop("emirates_id", None)
        phone = validated_data.pop("phone", None)
        validated_data.pop("payer", None)
        validated_data.pop("payer_code", None)
        validated_data.pop("member_id", None)

        for attr, value in validated_data.items():
            setattr(instance, attr, value)
        if full_name is not None:
            instance.set_full_name(full_name)
        if emirates_id is not None:
            instance.set_emirates_id(emirates_id)
        if phone is not None:
            from apps.common.encryption import encrypt

            instance.contact_phone_enc = encrypt(phone) if phone else None
        instance.save()
        return instance


class ClaimLineSerializer(serializers.ModelSerializer):
    class Meta:
        model = ServiceLine
        fields = (
            "id",
            "code",
            "code_system",
            "description",
            "quantity",
            "modifier",
            "net_aed",
            "clinician_id",
            "diagnosis_refs",
            "auth_required",
            "auth_decision",
            "doc_ready",
            "requested_amount_aed",
            "approved_amount_aed",
            "created_at",
        )
        read_only_fields = ("id", "created_at")


class ClaimStatusHistorySerializer(serializers.ModelSerializer):
    reason_category = serializers.SlugRelatedField(slug_field="key", read_only=True)

    class Meta:
        model = CaseStatusHistory
        fields = (
            "id",
            "field_changed",
            "from_value",
            "to_value",
            "actor",
            "reason_category",
            "reason_notes",
            "changed_at",
        )


class ClaimSerializer(serializers.ModelSerializer):
    """Case queue / detail — 5-axis statuses."""

    lines = ClaimLineSerializer(source="service_lines", many=True, read_only=True)
    status_history = ClaimStatusHistorySerializer(many=True, read_only=True)
    patient_detail = serializers.SerializerMethodField()
    payer_detail = PayerBriefSerializer(source="payer", read_only=True)
    claim_number = serializers.CharField(read_only=True)
    organization = serializers.UUIDField(source="tenant_id", read_only=True)
    allowed_transitions = serializers.SerializerMethodField()

    class Meta:
        model = Claim
        fields = (
            "id",
            "case_ref",
            "claim_number",
            "organization",
            "tenant",
            "patient",
            "patient_detail",
            "payer",
            "payer_detail",
            "coverage",
            "encounter",
            "visit",
            "eligibility_reference",
            "service_summary",
            "workflow_step",
            "risk_level",
            "readiness_score",
            "agent_decision",
            "agent_explanation",
            "rule_cited",
            "sla_minutes_remaining",
            "near_breach",
            "shadow_mode",
            "review_status",
            "submission_status",
            "decision_status",
            "billing_status",
            "payment_status",
            "status",
            "override_reason",
            "lines",
            "status_history",
            "allowed_transitions",
            "created_at",
            "updated_at",
        )
        read_only_fields = fields

    def get_patient_detail(self, obj):
        p = obj.patient
        return {
            "id": p.id,
            "full_name": p.get_full_name() or "",
            "mrn": p.mrn,
            "emirates_id": p.get_emirates_id() or "",
            "gender": p.gender,
        }

    def get_allowed_transitions(self, obj):
        from apps.claims.services.status import claim_status_service

        return sorted(claim_status_service.allowed_targets(obj.status))


class ClaimTransitionSerializer(serializers.Serializer):
    to_status = serializers.CharField()
    reason = serializers.CharField(required=False, allow_blank=True, default="")
    field = serializers.CharField(required=False, default="status")


class GenerateClaimSerializer(serializers.Serializer):
    encounter = serializers.UUIDField()
    fire_eligibility = serializers.BooleanField(default=True)
    unit_price_default = serializers.DecimalField(
        max_digits=12, decimal_places=2, required=False, default=Decimal("150.00")
    )


class AttestEncounterSerializer(serializers.Serializer):
    """Attestation flow removed with ProposedCode/AttestedCode — stub request body."""

    accept_all = serializers.BooleanField(default=True)
    code_ids = serializers.ListField(
        child=serializers.UUIDField(), required=False, allow_empty=True
    )
    generate_claim = serializers.BooleanField(default=True)
    fire_eligibility = serializers.BooleanField(default=True)
