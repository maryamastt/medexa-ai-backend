from datetime import date
from decimal import Decimal

from rest_framework import serializers

from apps.accounts.models import Facility
from apps.claims.exceptions import EmiratesIdValidationError
from apps.claims.models import (
    Claim,
    ClaimLine,
    ClaimStatusHistory,
    Coverage,
    Patient,
    Payer,
)
from apps.claims.validators import validate_emirates_id
from apps.encounters.models import AttestedCode, ProposedCode


class FacilityBriefSerializer(serializers.ModelSerializer):
    class Meta:
        model = Facility
        fields = ("id", "name", "code", "city", "emirate")


class PayerSerializer(serializers.ModelSerializer):
    class Meta:
        model = Payer
        fields = (
            "id",
            "code",
            "name",
            "country",
            "logo_url",
            "default_sla_minutes",
            "contact_email",
            "claims_last_7d",
            "approval_rate",
            "denial_rate",
            "inpatient_share",
            "is_active",
            "created_at",
        )
        read_only_fields = ("created_at",)


class PayerBriefSerializer(serializers.ModelSerializer):
    class Meta:
        model = Payer
        fields = ("id", "code", "name")


class PatientSerializer(serializers.ModelSerializer):
    """Ijaza /new-medexa patient strip + ALP-67 fields."""

    full_name = serializers.SerializerMethodField()
    age = serializers.SerializerMethodField()
    age_sex = serializers.SerializerMethodField()
    facility_detail = FacilityBriefSerializer(source="facility", read_only=True)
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
            "facility",
            "facility_detail",
            "mrn",
            "first_name",
            "last_name",
            "full_name",
            "date_of_birth",
            "age",
            "gender",
            "age_sex",
            "emirates_id",
            "phone",
            "email",
            "nationality",
            "preferred_language",
            "is_active",
            "payer",
            "payer_code",
            "member_id",
            "payer_detail",
            "created_at",
        )
        read_only_fields = ("created_at",)

    def get_full_name(self, obj):
        return obj.full_name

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
            obj.coverages.filter(status=Coverage.Status.ACTIVE)
            .select_related("payer")
            .first()
        )
        if not coverage:
            return None
        return {
            "id": coverage.payer_id,
            "code": coverage.payer.code,
            "name": coverage.payer.name,
            "member_id": coverage.member_id,
            "status": coverage.status,
        }

    def validate_emirates_id(self, value):
        try:
            return validate_emirates_id(value or "", required=False)
        except EmiratesIdValidationError as exc:
            raise serializers.ValidationError(str(exc)) from exc

    def validate(self, attrs):
        facility = attrs.get("facility") or getattr(self.instance, "facility", None)
        organization = attrs.get("organization") or getattr(
            self.instance, "organization", None
        )
        if self.instance is None and facility is None:
            raise serializers.ValidationError(
                {"facility": "Facility is required (patient belongs to a facility)."}
            )
        if facility and organization and facility.organization_id != organization.id:
            raise serializers.ValidationError(
                {"facility": "Facility must belong to the same organization."}
            )
        return attrs

    def create(self, validated_data):
        payer = validated_data.pop("payer", None)
        payer_code = (validated_data.pop("payer_code", "") or "").strip().upper()
        member_id = validated_data.pop("member_id", "")
        patient = super().create(validated_data)

        if payer is None and payer_code:
            payer, _ = Payer.objects.get_or_create(
                code=payer_code,
                defaults={"name": payer_code.title(), "country": "AE"},
            )

        if payer:
            Coverage.objects.create(
                patient=patient,
                payer=payer,
                member_id=member_id or f"MEM-{patient.mrn}",
                status=Coverage.Status.ACTIVE,
            )
        return patient


class ClaimLineSerializer(serializers.ModelSerializer):
    class Meta:
        model = ClaimLine
        fields = (
            "id",
            "line_number",
            "cpt_code",
            "modifier",
            "icd10_code",
            "icd_codes",
            "description",
            "units",
            "unit_price",
            "billed_amount",
            "paid_amount",
            "variance",
            "line_status",
            "denial_code",
            "attested_code",
            "created_at",
        )
        read_only_fields = ("id", "variance", "created_at")


class ClaimStatusHistorySerializer(serializers.ModelSerializer):
    class Meta:
        model = ClaimStatusHistory
        fields = (
            "id",
            "from_status",
            "to_status",
            "from_stage",
            "to_stage",
            "changed_by",
            "reason",
            "source",
            "created_at",
        )


class ClaimSerializer(serializers.ModelSerializer):
    """Ijaza claims queue + claim detail card shape."""

    lines = ClaimLineSerializer(many=True, read_only=True)
    status_history = ClaimStatusHistorySerializer(many=True, read_only=True)
    patient_detail = serializers.SerializerMethodField()
    payer_detail = PayerBriefSerializer(source="payer", read_only=True)
    facility_detail = FacilityBriefSerializer(source="facility", read_only=True)
    allowed_transitions = serializers.SerializerMethodField()

    class Meta:
        model = Claim
        fields = (
            "id",
            "claim_number",
            "organization",
            "facility",
            "facility_detail",
            "patient",
            "patient_detail",
            "payer",
            "payer_detail",
            "coverage",
            "encounter",
            "claim_type",
            "status",
            "agent_stage",
            "pipeline_stage",
            "journey_percent",
            "service_date",
            "procedure_summary",
            "sla_due_at",
            "assigned_to",
            "agent_recommendation",
            "recommendation_score",
            "governing_rule_code",
            "data_completeness_score",
            "payment_likelihood",
            "denial_likelihood",
            "avg_payer_response_minutes",
            "risk_flags",
            "improvement_levers",
            "total_amount",
            "currency",
            "created_by",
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
            "full_name": p.full_name,
            "mrn": p.mrn,
            "emirates_id": p.emirates_id,
            "gender": p.gender,
        }

    def get_allowed_transitions(self, obj):
        from apps.claims.services.status import claim_status_service

        return sorted(claim_status_service.allowed_targets(obj.status))


class ClaimTransitionSerializer(serializers.Serializer):
    to_status = serializers.ChoiceField(choices=Claim.Status.choices)
    reason = serializers.CharField(required=False, allow_blank=True, default="")


class GenerateClaimSerializer(serializers.Serializer):
    encounter = serializers.IntegerField()
    fire_eligibility = serializers.BooleanField(default=True)
    unit_price_default = serializers.DecimalField(
        max_digits=12, decimal_places=2, required=False, default=Decimal("150.00")
    )


class AttestCodeItemSerializer(serializers.Serializer):
    """One clinician decision for a proposed code (confirm, edit, or reject)."""

    proposed_code_id = serializers.IntegerField()
    status = serializers.ChoiceField(choices=AttestedCode.Status.choices)
    code_system = serializers.ChoiceField(
        choices=ProposedCode.CodeSystem.choices, required=False
    )
    code = serializers.CharField(required=False, allow_blank=True, max_length=32)
    description = serializers.CharField(
        required=False, allow_blank=True, max_length=512
    )

    def validate(self, attrs):
        proposed = ProposedCode.objects.filter(pk=attrs["proposed_code_id"]).first()
        if proposed is None:
            raise serializers.ValidationError(
                {"proposed_code_id": "Proposed code not found."}
            )

        if not attrs.get("code_system"):
            attrs["code_system"] = proposed.code_system
        if not attrs.get("code"):
            attrs["code"] = proposed.code
        if attrs.get("description") is None:
            attrs["description"] = proposed.description
        return attrs


class AttestEncounterSerializer(serializers.Serializer):
    """
    Clinician attestation → AttestedCode → optional claim gen.

    Preferred body: items[] with accepted | modified | rejected per proposed code.
    Legacy body: accept_all / code_ids (still supported until callers migrate).
    """

    items = AttestCodeItemSerializer(many=True, required=False)
    accept_all = serializers.BooleanField(default=True)
    code_ids = serializers.ListField(
        child=serializers.IntegerField(), required=False, allow_empty=True
    )
    generate_claim = serializers.BooleanField(default=True)
    fire_eligibility = serializers.BooleanField(default=True)

    def validate(self, attrs):
        items = attrs.get("items")
        if items is None:
            return attrs

        if not items:
            raise serializers.ValidationError(
                {"items": "At least one attestation item is required."}
            )

        seen_ids = set()
        for item in items:
            pc_id = item["proposed_code_id"]
            if pc_id in seen_ids:
                raise serializers.ValidationError(
                    {"items": f"Duplicate proposed_code_id: {pc_id}."}
                )
            seen_ids.add(pc_id)

        confirmed = [
            item
            for item in items
            if item["status"]
            in (AttestedCode.Status.ACCEPTED, AttestedCode.Status.MODIFIED)
        ]
        has_diagnosis = any(
            item.get("code_system") == ProposedCode.CodeSystem.ICD10
            for item in confirmed
        )
        has_procedure = any(
            item.get("code_system") == ProposedCode.CodeSystem.CPT for item in confirmed
        )
        if not has_diagnosis:
            raise serializers.ValidationError(
                "At least one confirmed diagnosis code (ICD10) is required."
            )
        if not has_procedure:
            raise serializers.ValidationError(
                "At least one confirmed procedure code (CPT) is required."
            )
        return attrs

