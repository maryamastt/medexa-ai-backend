from datetime import date

from rest_framework import serializers

from apps.accounts.models import Facility
from apps.claims.models import (
    Claim,
    ClaimLine,
    ClaimStatusHistory,
    Coverage,
    Patient,
    Payer,
)


class FacilityBriefSerializer(serializers.ModelSerializer):
    class Meta:
        model = Facility
        fields = ("id", "name", "code", "city")


class PayerBriefSerializer(serializers.ModelSerializer):
    class Meta:
        model = Payer
        fields = ("id", "code", "name")


class PayerSerializer(serializers.ModelSerializer):
    class Meta:
        model = Payer
        fields = ("id", "code", "name", "country", "is_active", "created_at")


class PatientSerializer(serializers.ModelSerializer):
    """
    Shape aligned with ijaza-fe /new-medexa patient strip:
    name, age/sex, MRN, facility, payer.
    """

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
    organization = serializers.PrimaryKeyRelatedField(read_only=True)
    facility = serializers.PrimaryKeyRelatedField(read_only=True)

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
            "payer",
            "payer_code",
            "member_id",
            "payer_detail",
            "created_at",
        )
        read_only_fields = ("created_at", "organization", "facility")

    def get_full_name(self, obj):
        return f"{obj.first_name} {obj.last_name}".strip()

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
            "claim",
            "line_number",
            "cpt_code",
            "icd_codes",
            "description",
            "quantity",
            "unit_price",
            "attested_code",
            "created_at",
        )
        read_only_fields = ("claim",)


class ClaimStatusHistorySerializer(serializers.ModelSerializer):
    class Meta:
        model = ClaimStatusHistory
        fields = (
            "id",
            "claim",
            "from_status",
            "to_status",
            "changed_by",
            "reason",
            "source",
            "created_at",
        )


class ClaimSerializer(serializers.ModelSerializer):
    lines = ClaimLineSerializer(many=True, read_only=True)
    payer_detail = PayerBriefSerializer(source="payer", read_only=True)

    class Meta:
        model = Claim
        fields = (
            "id",
            "organization",
            "facility",
            "patient",
            "payer",
            "payer_detail",
            "coverage",
            "encounter",
            "claim_number",
            "claim_type",
            "status",
            "service_date",
            "total_amount",
            "currency",
            "created_by",
            "lines",
            "created_at",
            "updated_at",
        )
        read_only_fields = (
            "organization",
            "facility",
            "patient",
            "payer",
            "coverage",
            "encounter",
            "claim_number",
            "created_by",
            "created_at",
            "updated_at",
        )
