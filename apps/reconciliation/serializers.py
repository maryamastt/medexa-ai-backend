from rest_framework import serializers

from apps.reconciliation.models import (
    DenialHandoff,
    LedgerEntry,
    ReconciliationReview,
    Remittance,
    RemittanceLine,
)


class RemittanceLineSerializer(serializers.ModelSerializer):
    class Meta:
        model = RemittanceLine
        fields = (
            "id",
            "line_number",
            "cpt_code",
            "billed_amount",
            "paid_amount",
            "variance",
            "denial_code",
            "adjustment_reason",
            "inferred_reason",
            "line_status",
            "claim_line",
        )


class RemittanceSerializer(serializers.ModelSerializer):
    lines = RemittanceLineSerializer(many=True, read_only=True)
    payment_status = serializers.CharField(source="status", read_only=True)

    class Meta:
        model = Remittance
        fields = (
            "id",
            "remittance_number",
            "claim_ref",
            "claim",
            "payer",
            "status",
            "payment_status",
            "billed_amount",
            "paid_amount",
            "variance_amount",
            "currency",
            "paid_at",
            "notes",
            "agent_run",
            "lines",
            "created_at",
        )


class LedgerEntrySerializer(serializers.ModelSerializer):
    class Meta:
        model = LedgerEntry
        fields = (
            "id",
            "claim",
            "claim_line",
            "remittance",
            "amount",
            "entry_type",
            "recorded_by",
            "note",
            "created_at",
        )


class ReconciliationReviewSerializer(serializers.ModelSerializer):
    class Meta:
        model = ReconciliationReview
        fields = (
            "id",
            "claim",
            "remittance",
            "agent_decision",
            "reviewer",
            "variance_reason",
            "reasoning",
            "agreed_with_agent",
            "created_at",
        )


class DenialHandoffSerializer(serializers.ModelSerializer):
    class Meta:
        model = DenialHandoff
        fields = (
            "id",
            "claim",
            "reconciliation_review",
            "payload",
            "status",
            "created_at",
        )


class FlagVarianceSerializer(serializers.Serializer):
    variance_reason = serializers.ChoiceField(
        choices=ReconciliationReview.VarianceReason.choices
    )
    reasoning = serializers.CharField(required=False, allow_blank=True, default="")


class PostPaymentSerializer(serializers.Serializer):
    as_write_off = serializers.BooleanField(required=False, default=False)
    note = serializers.CharField(required=False, allow_blank=True, default="")
    remittance_id = serializers.IntegerField(required=False)
