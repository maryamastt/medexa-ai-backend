from rest_framework import serializers
from apps.eligibility.contracts import VISIT_TYPE_TO_API, outcome_api
from .models import Visit


class VisitCreateSerializer(serializers.Serializer):
    emiratesId = serializers.CharField(max_length=64)
    coverageId = serializers.UUIDField(required=False, allow_null=True)
    facilityId = serializers.CharField(max_length=128)
    department = serializers.CharField(max_length=128, trim_whitespace=False)
    visitType = serializers.ChoiceField(choices=("SCHEDULED", "WALK_IN", "EMERGENCY", "REFERRAL"))
    serviceType = serializers.CharField(max_length=600)
    serviceContextSource = serializers.ChoiceField(choices=("MANUAL", "APPOINTMENT", "REFERRAL"), required=False, default="MANUAL")


class VisitSerializer(serializers.ModelSerializer):
    tenantId = serializers.UUIDField(source="tenant_id", read_only=True)
    patientId = serializers.UUIDField(source="patient_id", read_only=True)
    coverageId = serializers.UUIDField(source="coverage_id", read_only=True, allow_null=True)
    facilityId = serializers.CharField(source="facility_id", read_only=True)
    registeredAt = serializers.DateTimeField(source="checked_in_at", read_only=True)
    registeredOn = serializers.DateField(source="registered_on", read_only=True)
    registeredBy = serializers.UUIDField(source="checked_in_by_id", read_only=True)
    closedAt = serializers.DateTimeField(source="closed_at", read_only=True, allow_null=True)
    eligibilityReference = serializers.CharField(source="eligibility_reference", read_only=True, allow_null=True)
    requestedService = serializers.SerializerMethodField()
    visitType = serializers.SerializerMethodField()
    eligibilityState = serializers.SerializerMethodField()

    def get_visitType(self, obj):
        return VISIT_TYPE_TO_API.get(obj.visit_type, obj.visit_type)
    def get_eligibilityState(self, obj):
        return outcome_api(obj.eligibility_state)
    def get_requestedService(self, obj):
        return {"cptCode": obj.requested_cpt_code, "serviceDescription": obj.service_description, "benefitCategory": obj.benefit_category, "source": obj.service_context_source} if obj.requested_cpt_code else None

    class Meta:
        model = Visit
        fields = ("id", "tenantId", "patientId", "coverageId", "facilityId", "department", "requestedService", "visitType", "registeredAt", "registeredOn", "registeredBy", "eligibilityState", "eligibilityReference", "closedAt")
