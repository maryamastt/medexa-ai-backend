from django.db.models import Count
from rest_framework import serializers

from apps.common.enums import ReconExceptionResolution, ReconStatus
from apps.reconciliation.models import (
    ReconException,
    RemitLine,
    Remittance,
    Reconciliation,
    Variance,
)


class RemitLineSerializer(serializers.ModelSerializer):
    billed_amount = serializers.DecimalField(
        source="net_aed", max_digits=12, decimal_places=2, read_only=True
    )
    paid_amount = serializers.DecimalField(
        source="payment_amount_aed", max_digits=12, decimal_places=2, read_only=True
    )
    cpt_code = serializers.CharField(source="code", read_only=True)
    line_status = serializers.CharField(source="status", read_only=True)

    class Meta:
        model = RemitLine
        fields = (
            "id",
            "activity_id",
            "code",
            "cpt_code",
            "net_aed",
            "payment_amount_aed",
            "billed_amount",
            "paid_amount",
            "denial_code",
            "adjustment_reason",
            "service_line",
            "status",
            "line_status",
            "created_at",
        )


class RemittanceSerializer(serializers.ModelSerializer):
    lines = RemitLineSerializer(many=True, read_only=True)
    remittance_number = serializers.CharField(source="payment_reference", read_only=True)
    paid_at = serializers.DateField(source="date_settlement", read_only=True)

    class Meta:
        model = Remittance
        fields = (
            "id",
            "payment_reference",
            "remittance_number",
            "claim_submission",
            "id_payer",
            "date_settlement",
            "paid_at",
            "xml_s3_key",
            "received_at",
            "parse_status",
            "parse_error",
            "lines",
            "created_at",
        )


class ReconciliationSerializer(serializers.ModelSerializer):
    class Meta:
        model = Reconciliation
        fields = (
            "id",
            "case",
            "claim_id",
            "payer",
            "remittance",
            "agent_decision",
            "billed_aed",
            "paid_aed",
            "variance_aed",
            "status",
            "investigation_status",
            "posted_at",
            "created_at",
        )


class VarianceSerializer(serializers.ModelSerializer):
    class Meta:
        model = Variance
        fields = (
            "id",
            "reconciliation",
            "remit_line",
            "service_line",
            "amount_aed",
            "denial_code",
            "reason",
            "reason_code",
            "status",
            "owner",
            "due_at",
            "resolved_aed",
            "resolved_at",
            "routed_to_appeal",
            "appeal_id",
            "created_at",
        )


class ReconExceptionSerializer(serializers.ModelSerializer):
    class Meta:
        model = ReconException
        fields = (
            "id",
            "reconciliation",
            "kind",
            "service_line",
            "remit_line",
            "status",
            "resolution_kind",
            "resolution_notes",
            "resolved_by",
            "resolved_at",
            "created_at",
            "updated_at",
        )


class FlagVarianceSerializer(serializers.Serializer):
    # `variance_reason` kept for the existing FE contract (snake or label);
    # `reason_code` is the WP-84/85 routing enum.
    variance_reason = serializers.CharField(required=False, allow_blank=True, default="")
    reason_code = serializers.ChoiceField(
        choices=("ContractualWriteOff", "GenuineUnderpayment", "PayerError"),
        required=False,
        allow_null=True,
    )
    reasoning = serializers.CharField(required=False, allow_blank=True, default="")
    owner_name = serializers.CharField(required=False, allow_blank=True, default="")
    due_date = serializers.DateField(required=False, allow_null=True)

    def validate(self, attrs):
        if attrs.get("reason_code"):
            return attrs
        raw = (attrs.get("variance_reason") or "").strip().lower().replace("-", " ").replace("_", " ")
        mapped = {
            "payer error": "PayerError",
            "genuine underpayment": "GenuineUnderpayment",
            "contractual write off": "ContractualWriteOff",
        }.get(raw)
        if mapped:
            attrs["reason_code"] = mapped
        return attrs


class ResolveExceptionSerializer(serializers.Serializer):
    resolution_kind = serializers.ChoiceField(choices=ReconExceptionResolution.choices)
    notes = serializers.CharField(required=False, allow_blank=True, default="")


class ResolveVarianceSerializer(serializers.Serializer):
    outcome = serializers.ChoiceField(choices=("recovered", "written_off"))
    resolved_amount = serializers.DecimalField(
        max_digits=12, decimal_places=2, required=False, allow_null=True
    )


class ReviewAgentDecisionSerializer(serializers.Serializer):
    decision = serializers.ChoiceField(choices=("accept", "reject", "override"))
    override_reason = serializers.CharField(required=False, allow_blank=True, default="")


class PostPaymentSerializer(serializers.Serializer):
    note = serializers.CharField(required=False, allow_blank=True, default="")
    remittance_id = serializers.UUIDField(required=False)


def attach_worklist_context(remittances: list[Remittance]) -> list[Remittance]:
    """Batch-load everything RemittanceWorklistSerializer would otherwise fetch per row.

    The serializer reads each row's reconciliation, latest denial, latest
    variance and open-exception count. Left to resolve themselves that is four
    queries per row — several hundred for one worklist request. Loading them
    in four queries total and priming the per-instance caches keeps the
    serializer unchanged and the request flat.
    """
    from apps.denials.models import DenialCase

    if not remittances:
        return remittances

    claim_ids = {
        r.claim_submission.claim_id
        for r in remittances
        if getattr(r, "claim_submission_id", None) and getattr(r, "claim_submission", None)
    }
    tenant_ids = {r.tenant_id for r in remittances if r.tenant_id}

    recons = {}
    if tenant_ids and claim_ids:
        recons = {
            (r.tenant_id, r.claim_id): r
            for r in Reconciliation.objects.filter(
                tenant_id__in=tenant_ids, claim_id__in=claim_ids
            )
            .select_related("case", "payer", "case__patient")
            .order_by("created_at")
        }

    denials = {}
    if tenant_ids and claim_ids:
        denials = {
            (d.tenant_id, d.claim_id): d
            for d in DenialCase.objects.filter(
                tenant_id__in=tenant_ids, claim_id__in=claim_ids
            )
            .prefetch_related("appeals")
            .order_by("created_at")
        }

    recon_ids = [r.id for r in recons.values()]
    variances: dict = {}
    if recon_ids:
        for v in Variance.objects.filter(reconciliation_id__in=recon_ids).order_by("created_at"):
            variances[v.reconciliation_id] = v

    open_counts: dict = {}
    if recon_ids:
        for row in (
            ReconException.objects.filter(reconciliation_id__in=recon_ids, status="Open")
            .values("reconciliation_id")
            .annotate(n=Count("id"))
        ):
            open_counts[row["reconciliation_id"]] = row["n"]

    for remittance in remittances:
        cid = getattr(getattr(remittance, "claim_submission", None), "claim_id", None)
        key = (remittance.tenant_id, cid) if cid else None
        recon = recons.get(key) if key else None
        remittance._wl_recon = recon
        remittance._wl_latest_denial = denials.get(key) if key else None
        remittance._wl_variance = variances.get(recon.id) if recon else None
        remittance._wl_open_exceptions = open_counts.get(recon.id, 0) if recon else 0
    return remittances


class RemittanceWorklistSerializer(serializers.ModelSerializer):
    """Worklist row shaped for FE Reconciliation table.

    Call attach_worklist_context() on the page before serializing, otherwise
    every SerializerMethodField below resolves its own queries.
    """

    remittance_number = serializers.CharField(source="payment_reference", read_only=True)
    claim_id = serializers.SerializerMethodField()
    claim_number = serializers.SerializerMethodField()
    patient_name = serializers.SerializerMethodField()
    payer_name = serializers.SerializerMethodField()
    billed_amount = serializers.SerializerMethodField()
    paid_amount = serializers.SerializerMethodField()
    variance_amount = serializers.SerializerMethodField()
    status = serializers.SerializerMethodField()
    claim_status = serializers.SerializerMethodField()
    payment_status = serializers.SerializerMethodField()
    paid_at = serializers.DateField(source="date_settlement", read_only=True)
    posted_at = serializers.SerializerMethodField()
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
    investigation_status = serializers.SerializerMethodField()
    open_exception_count = serializers.SerializerMethodField()
    denial_codes = serializers.SerializerMethodField()

    class Meta:
        model = Remittance
        fields = (
            "id",
            "remittance_number",
            "claim_id",
            "claim_number",
            "patient_name",
            "payer_name",
            "billed_amount",
            "paid_amount",
            "variance_amount",
            "status",
            "claim_status",
            "payment_status",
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
            "investigation_status",
            "open_exception_count",
            "denial_codes",
        )

    def _recon(self, obj: Remittance) -> Reconciliation | None:
        cached = getattr(obj, "_wl_recon", ...)
        if cached is not ...:
            return cached
        claim_id = getattr(getattr(obj, "claim_submission", None), "claim_id", None)
        if not claim_id:
            obj._wl_recon = None
            return None
        recon = (
            Reconciliation.objects.filter(tenant_id=obj.tenant_id, claim_id=claim_id)
            .select_related("case", "payer", "case__patient")
            .order_by("-created_at")
            .first()
        )
        obj._wl_recon = recon
        return recon

    def get_claim_id(self, obj):
        recon = self._recon(obj)
        return str(recon.case_id) if recon else None

    def get_claim_number(self, obj):
        return getattr(getattr(obj, "claim_submission", None), "claim_id", "") or ""

    def get_patient_name(self, obj):
        recon = self._recon(obj)
        if not recon or not recon.case_id or not recon.case.patient_id:
            return ""
        p = recon.case.patient
        try:
            return p.get_full_name() or ""
        except Exception:
            return p.mrn or ""

    def get_payer_name(self, obj):
        recon = self._recon(obj)
        return recon.payer.name if recon and recon.payer_id else ""

    def get_billed_amount(self, obj):
        recon = self._recon(obj)
        return recon.billed_aed if recon else 0

    def get_paid_amount(self, obj):
        recon = self._recon(obj)
        return recon.paid_aed if recon else 0

    def get_variance_amount(self, obj):
        recon = self._recon(obj)
        return recon.variance_aed if recon else 0

    def get_status(self, obj):
        recon = self._recon(obj)
        return recon.status if recon else ReconStatus.UNMATCHED

    def get_claim_status(self, obj):
        recon = self._recon(obj)
        return recon.case.status if recon and recon.case_id else ""

    def get_payment_status(self, obj):
        recon = self._recon(obj)
        return recon.case.payment_status if recon and recon.case_id else ""

    def get_posted_at(self, obj):
        recon = self._recon(obj)
        return recon.posted_at if recon else None

    def get_decision(self, obj):
        recon = self._recon(obj)
        return recon.status if recon else None

    def get_confidence(self, obj):
        return None

    def get_recommended_action(self, obj):
        recon = self._recon(obj)
        if recon is None:
            return None
        if recon.status == ReconStatus.MATCHED:
            return "Post payment"
        if recon.status in (ReconStatus.UNDERPAID, ReconStatus.SHORT_PAID):
            return "Flag variance"
        return "Investigate"

    def get_explanation(self, obj):
        recon = self._recon(obj)
        if recon is None:
            return None
        return f"billed={recon.billed_aed} paid={recon.paid_aed} variance={recon.variance_aed}"

    def get_risk_flags(self, obj):
        return []

    def get_cited_rule_ids(self, obj):
        return []

    def get_variance_case(self, obj):
        cached = getattr(obj, "_wl_variance", ...)
        if cached is not ...:
            return VarianceSerializer(cached).data if cached else None
        recon = self._recon(obj)
        if recon is None:
            return None
        v = Variance.objects.filter(reconciliation=recon).order_by("-created_at").first()
        return VarianceSerializer(v).data if v else None

    def get_human_review_status(self, obj):
        return None

    def _latest_denial(self, obj):
        cached = getattr(obj, "_wl_latest_denial", ...)
        if cached is not ...:
            return cached
        from apps.denials.models import DenialCase

        d = (
            DenialCase.objects.filter(
                tenant_id=obj.tenant_id,
                claim_id=obj.claim_submission.claim_id,
            )
            .prefetch_related("appeals")
            .order_by("-created_at")
            .first()
        )
        obj._wl_latest_denial = d
        return d

    def get_denial_id(self, obj):
        d = self._latest_denial(obj)
        return str(d.id) if d else None

    def get_denial_number(self, obj):
        d = self._latest_denial(obj)
        if not d:
            return None
        from apps.denials.services import format_appeal_display_id
        return format_appeal_display_id(d)

    def get_denial_status(self, obj):
        d = self._latest_denial(obj)
        return d.status if d else None

    def get_appeal_status(self, obj):
        d = self._latest_denial(obj)
        if d is None:
            return None
        appeal = d.appeals.order_by("created_at").first()
        return appeal.status if appeal else None

    def get_investigation_status(self, obj):
        recon = self._recon(obj)
        return recon.investigation_status if recon else None

    def get_open_exception_count(self, obj):
        cached = getattr(obj, "_wl_open_exceptions", ...)
        if cached is not ...:
            return cached
        recon = self._recon(obj)
        if recon is None:
            return 0
        return ReconException.objects.filter(reconciliation=recon, status="Open").count()

    def get_denial_codes(self, obj):
        """Distinct ERA denial codes on this remittance's lines (order preserved)."""
        codes: list[str] = []
        seen: set[str] = set()
        for line in obj.lines.all():
            code = line.denial_code_id
            if code and code not in seen:
                seen.add(code)
                codes.append(code)
        return codes
