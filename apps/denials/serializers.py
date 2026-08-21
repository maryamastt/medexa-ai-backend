from rest_framework import serializers

from apps.denials.models import Appeal, Denial, DenialCase


class AppealSerializer(serializers.ModelSerializer):
    class Meta:
        model = Appeal
        fields = (
            "id",
            "denial_case",
            "status",
            "drafted_by",
            "evidence",
            "regulatory_citation",
            "urgency_score",
            "value_score",
            "winnability_score",
            "priority_score",
            "submitted_at",
            "outcome_at",
            "recovered_aed",
            "created_at",
        )


class DenialSerializer(serializers.ModelSerializer):
    claim_number = serializers.CharField(source="claim_id", read_only=True)
    patient_name = serializers.SerializerMethodField()
    payer_name = serializers.CharField(source="payer.name", read_only=True)
    appeals = AppealSerializer(many=True, read_only=True)
    category = serializers.CharField(source="root_cause", read_only=True)
    amount = serializers.DecimalField(
        source="amount_aed", max_digits=12, decimal_places=2, read_only=True
    )
    fe_case = serializers.SerializerMethodField()

    class Meta:
        model = Denial
        fields = (
            "id",
            "tenant",
            "case",
            "claim_id",
            "claim_number",
            "patient_name",
            "payer",
            "payer_name",
            "denial_code",
            "root_cause",
            "category",
            "evidence_template_id",
            "amount",
            "amount_aed",
            "value_at_stake",
            "deadline_at",
            "winnability",
            "winnability_score",
            "urgency_score",
            "priority_rank",
            "appeal_draft",
            "status",
            "appeal_status_updated_at",
            "eclaim_payload_id",
            "submitted_at",
            "transaction_reference",
            "outcome_status",
            "outcome_amount",
            "time_to_resolution",
            "impact_roi",
            "decided_at",
            "fwa_flag",
            "hical_reference",
            "hical_filed_at",
            "appeals",
            "fe_case",
            "created_at",
            "updated_at",
        )

    def get_patient_name(self, obj: DenialCase) -> str:
        from apps.denials.services import _patient_name

        if obj.case_id:
            return _patient_name(obj.case)
        return ""

    def get_fe_case(self, obj: DenialCase) -> dict:
        from apps.denials.services import denial_fe_payload

        return denial_fe_payload(obj)


class ResolveDenialSerializer(serializers.Serializer):
    outcome = serializers.ChoiceField(choices=("won", "lost"))


class TransitionDenialSerializer(serializers.Serializer):
    from apps.common.enums import AppealStatus
    status = serializers.ChoiceField(choices=AppealStatus.choices)
    reason = serializers.CharField(required=False, allow_blank=True)
