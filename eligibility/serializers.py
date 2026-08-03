from drf_spectacular.utils import extend_schema_serializer
from rest_framework import serializers

from .adapters.mock_payer import MOCK_SCENARIOS
from .models import AgentDecision, AuditEvent


class PatientInputSerializer(serializers.Serializer):
    full_name = serializers.CharField(max_length=200, allow_blank=False)
    emirates_id = serializers.CharField(
        max_length=50,
        allow_blank=False,
        help_text=(
            "Emirates ID as supplied by the caller. The mock does not invent or "
            "enforce a national checksum algorithm."
        ),
    )
    date_of_birth = serializers.DateField()


class InsuranceInputSerializer(serializers.Serializer):
    payer_id = serializers.CharField(max_length=80, allow_blank=False)
    member_id = serializers.CharField(max_length=100, allow_blank=False)
    policy_number = serializers.CharField(max_length=100, allow_blank=False)


class ServiceInputSerializer(serializers.Serializer):
    date_of_service = serializers.DateField()
    procedure_category = serializers.CharField(max_length=120, allow_blank=False)


class EligibilityRequestSerializer(serializers.Serializer):
    claim_id = serializers.CharField(max_length=100, allow_blank=False)
    encounter_id = serializers.CharField(max_length=100, allow_blank=False)
    patient = PatientInputSerializer()
    insurance = InsuranceInputSerializer()
    service = ServiceInputSerializer()
    mock_scenario = serializers.ChoiceField(
        choices=tuple(MOCK_SCENARIOS),
        required=False,
        default="eligible",
        help_text="Deterministic payer behavior. Defaults to eligible.",
    )


class EligibilityCheckResultSerializer(serializers.Serializer):
    name = serializers.CharField()
    status = serializers.ChoiceField(choices=("PASS", "FAIL", "REVIEW", "NOT_RUN"))
    rule_code = serializers.CharField(allow_null=True)
    details = serializers.JSONField()


class FailureReasonSerializer(serializers.Serializer):
    code = serializers.CharField()
    message = serializers.CharField()
    check = serializers.CharField(required=False)


class RetrySerializer(serializers.Serializer):
    scheduled = serializers.BooleanField()
    strategy = serializers.CharField()
    attempt = serializers.IntegerField()
    max_attempts = serializers.IntegerField()
    retry_after_seconds = serializers.IntegerField()


class EligibilityResponseSerializer(serializers.Serializer):
    request_id = serializers.UUIDField()
    claim_id = serializers.CharField()
    encounter_id = serializers.CharField()
    eligibility_decision = serializers.ChoiceField(
        choices=("ELIGIBLE", "NOT_ELIGIBLE", "NEEDS_REVIEW", "PENDING")
    )
    claim_status = serializers.ChoiceField(
        choices=(
            "READY_FOR_PREAUTH",
            "ELIGIBILITY_FAILED",
            "ELIGIBILITY_REVIEW_REQUIRED",
            "ELIGIBILITY_PENDING",
        )
    )
    checks = EligibilityCheckResultSerializer(many=True)
    payer_reference_id = serializers.CharField(allow_blank=True)
    failure_reasons = FailureReasonSerializer(many=True)
    requires_human_review = serializers.BooleanField()
    next_action = serializers.ChoiceField(
        choices=(
            "TRIGGER_PREAUTH",
            "ROUTE_TO_WORK_QUEUE",
            "RETRY_ELIGIBILITY",
        )
    )
    retry = RetrySerializer(allow_null=True)
    processed_at = serializers.DateTimeField()


class ValidationErrorSerializer(serializers.Serializer):
    error = serializers.JSONField()


class HealthSerializer(serializers.Serializer):
    status = serializers.CharField()
    service = serializers.CharField()
    mode = serializers.CharField()


class MockScenarioSerializer(serializers.Serializer):
    name = serializers.CharField()
    description = serializers.CharField()


class MockScenarioListSerializer(serializers.Serializer):
    scenarios = MockScenarioSerializer(many=True)


class AgentDecisionSerializer(serializers.ModelSerializer):
    class Meta:
        model = AgentDecision
        fields = "__all__"


@extend_schema_serializer(component_name="EligibilityAgentAuditEvent")
class AuditEventSerializer(serializers.ModelSerializer):
    class Meta:
        model = AuditEvent
        fields = "__all__"
