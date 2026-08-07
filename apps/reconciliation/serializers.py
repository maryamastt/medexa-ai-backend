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
            "posted_at",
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
            "owner_name",
            "due_date",
            "case_status",
            "resolved_amount",
            "resolved_at",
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
    owner_name = serializers.CharField(required=False, allow_blank=True, default="")
    due_date = serializers.DateField(required=False, allow_null=True)


class ResolveVarianceSerializer(serializers.Serializer):
    outcome = serializers.ChoiceField(choices=("recovered", "written_off"))
    resolved_amount = serializers.DecimalField(
        max_digits=12, decimal_places=2, required=False, allow_null=True
    )


class ReviewAgentDecisionSerializer(serializers.Serializer):
    remittance_id = serializers.IntegerField(required=False)
    action = serializers.ChoiceField(choices=("accept", "reject"))
    human_decision = serializers.ChoiceField(
        choices=ReconciliationReview.VarianceReason.choices,
        required=False,
        allow_blank=True,
    )
    rejection_reason = serializers.CharField(
        required=False, allow_blank=True, default=""
    )
    owner_name = serializers.CharField(required=False, allow_blank=True, default="")
    due_date = serializers.DateField(required=False, allow_null=True)


class PostPaymentSerializer(serializers.Serializer):
    as_write_off = serializers.BooleanField(required=False, default=False)
    note = serializers.CharField(required=False, allow_blank=True, default="")
    remittance_id = serializers.IntegerField(required=False)


class RemittanceWorklistSerializer(serializers.ModelSerializer):
    """Org worklist row for FE Reconciliation table + agent decision."""

    claim_id = serializers.IntegerField(read_only=True, allow_null=True)
    claim_number = serializers.SerializerMethodField()
    patient_name = serializers.SerializerMethodField()
    payer_name = serializers.SerializerMethodField()
    claim_status = serializers.SerializerMethodField()
    decision = serializers.SerializerMethodField()
    confidence = serializers.SerializerMethodField()
    recommended_action = serializers.SerializerMethodField()
    explanation = serializers.SerializerMethodField()
    risk_flags = serializers.SerializerMethodField()
    cited_rule_ids = serializers.SerializerMethodField()
    variance_case = serializers.SerializerMethodField()
    human_review_status = serializers.SerializerMethodField()
    denial_id = serializers.SerializerMethodField()
    denial_number = serializers.SerializerMethodField()
    denial_status = serializers.SerializerMethodField()
    appeal_status = serializers.SerializerMethodField()

    class Meta:
        model = Remittance
        fields = (
            "id",
            "remittance_number",
            "claim_id",
            "claim_number",
            "claim_ref",
            "patient_name",
            "payer_name",
            "billed_amount",
            "paid_amount",
            "variance_amount",
            "status",
            "claim_status",
            "paid_at",
            "posted_at",
            "created_at",
            "decision",
            "confidence",
            "recommended_action",
            "explanation",
            "risk_flags",
            "cited_rule_ids",
            "variance_case",
            "human_review_status",
            "denial_id",
            "denial_number",
            "denial_status",
            "appeal_status",
        )

    def _decision(self, obj: Remittance):
        run = obj.agent_run
        return getattr(run, "decision", None) if run else None

    def get_claim_number(self, obj: Remittance) -> str:
        if obj.claim_id:
            return obj.claim.claim_number
        return obj.claim_ref or ""

    def get_patient_name(self, obj: Remittance) -> str:
        if not obj.claim_id or not obj.claim.patient_id:
            return ""
        p = obj.claim.patient
        return (getattr(p, "full_name", None) or f"{p.first_name} {p.last_name}").strip()

    def get_payer_name(self, obj: Remittance) -> str:
        return obj.payer.name if obj.payer_id else ""

    def get_claim_status(self, obj: Remittance) -> str:
        return obj.claim.status if obj.claim_id else ""

    def get_decision(self, obj: Remittance):
        d = self._decision(obj)
        return d.decision if d else None

    def get_confidence(self, obj: Remittance):
        d = self._decision(obj)
        return float(d.confidence_score) if d and d.confidence_score is not None else None

    def get_recommended_action(self, obj: Remittance):
        d = self._decision(obj)
        return d.recommended_action if d else None

    def get_explanation(self, obj: Remittance):
        d = self._decision(obj)
        return d.reasoning_text if d else None

    def get_risk_flags(self, obj: Remittance):
        d = self._decision(obj)
        return list(d.risk_flags or []) if d else []

    def get_cited_rule_ids(self, obj: Remittance):
        run = obj.agent_run
        if not run:
            return []
        from apps.rules.models import RuleCitation

        return list(
            RuleCitation.objects.filter(agent_run=run).values_list("rule_id", flat=True)
        )

    def get_variance_case(self, obj: Remittance):
        review = obj.reviews.order_by("-id").first()
        if review is None:
            return None
        return ReconciliationReviewSerializer(review).data

    def get_human_review_status(self, obj: Remittance):
        """
        Remittance-level, not only the latest AgentDecision.
        Re-run creates a new decision; if a variance case / prior human review
        already exists, keep status so Accept/Reject stay hidden.
        """
        from apps.agents.models import HumanReview

        rev = obj.reviews.order_by("-id").first()
        if rev is not None:
            return "accepted" if rev.agreed_with_agent else "rejected"

        d = self._decision(obj)
        if d is None:
            return None
        hr = (
            HumanReview.objects.filter(agent_decision=d)
            .order_by("-id")
            .only("decision")
            .first()
        )
        if hr is not None:
            if hr.decision == HumanReview.Decision.ACCEPT:
                return "accepted"
            return "rejected"
        return "pending"

    def _latest_denial(self, obj: Remittance):
        cached = getattr(obj, "_wl_latest_denial", ...)
        if cached is not ...:
            return cached
        if not obj.claim_id:
            obj._wl_latest_denial = None
            return None
        from apps.denials.models import Denial

        d = (
            Denial.objects.filter(claim_id=obj.claim_id)
            .prefetch_related("appeals")
            .order_by("-id")
            .first()
        )
        obj._wl_latest_denial = d
        return d


    def get_denial_id(self, obj: Remittance):
        d = self._latest_denial(obj)
        return d.id if d else None

    def get_denial_number(self, obj: Remittance):
        d = self._latest_denial(obj)
        return d.denial_number if d else None

    def get_denial_status(self, obj: Remittance):
        d = self._latest_denial(obj)
        return d.status if d else None

    def get_appeal_status(self, obj: Remittance):
        d = self._latest_denial(obj)
        if d is None:
            return None
        appeal = d.appeals.order_by("id").first()
        return appeal.status if appeal else None
