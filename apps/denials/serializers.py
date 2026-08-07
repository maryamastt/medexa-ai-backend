from rest_framework import serializers

from apps.denials.models import Appeal, Denial


class AppealSerializer(serializers.ModelSerializer):
    class Meta:
        model = Appeal
        fields = (
            "id",
            "appeal_number",
            "status",
            "draft_letter",
            "submitted_at",
            "recovered_amount",
            "created_at",
        )


class DenialSerializer(serializers.ModelSerializer):
    claim_number = serializers.CharField(source="claim.claim_number", read_only=True)
    patient_name = serializers.SerializerMethodField()
    payer_name = serializers.CharField(source="payer.name", read_only=True)
    appeals = AppealSerializer(many=True, read_only=True)
    fe_case = serializers.SerializerMethodField()

    class Meta:
        model = Denial
        fields = (
            "id",
            "denial_number",
            "claim",
            "claim_number",
            "patient_name",
            "payer",
            "payer_name",
            "denial_code",
            "denial_reason",
            "amount",
            "currency",
            "status",
            "priority_score",
            "dhic_deadline_at",
            "appeals",
            "fe_case",
            "created_at",
        )

    def get_patient_name(self, obj: Denial) -> str:
        from apps.denials.services import _patient_name

        return _patient_name(obj.claim) if obj.claim_id else ""

    def get_fe_case(self, obj: Denial) -> dict:
        from apps.denials.services import denial_fe_payload

        return denial_fe_payload(obj)


class FromHandoffSerializer(serializers.Serializer):
    handoff_id = serializers.IntegerField()


class ResolveDenialSerializer(serializers.Serializer):
    outcome = serializers.ChoiceField(choices=("won", "lost"))
