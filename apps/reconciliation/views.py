from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.claims.models import Claim
from apps.common.api import ApiError, ErrorCode
from apps.common.nesting import get_profile, require_actor, require_parent
from apps.reconciliation.models import ReconException, Remittance
from apps.reconciliation.services import (
    flag_variance,
    ingest_remittance,
    post_payment,
    resolve_exception,
    resolve_variance,
    review_agent_decision,
    run_reconciliation,
)
from apps.reconciliation.serializers import (
    attach_worklist_context,
    FlagVarianceSerializer,
    PostPaymentSerializer,
    ReconExceptionSerializer,
    RemittanceSerializer,
    RemittanceWorklistSerializer,
    ResolveExceptionSerializer,
    ResolveVarianceSerializer,
    ReviewAgentDecisionSerializer,
    VarianceSerializer,
)


def _remittance_for_claim(claim):
    return (
        Remittance.objects.filter(claim_submission__claim_id=claim.case_ref)
        .prefetch_related("lines")
        .select_related("claim_submission")
        .order_by("-received_at")
        .first()
    )


class RemittanceWorklistView(APIView):
    """Legacy worklist feed for the reconciliation table.

    Returns a bare array, unlike the spec's CollectionResponse — shipped
    clients read it that way, and the §3.4-conformant listings live at
    GET /api/remittances and GET /api/variances. The page size is a
    caller-supplied `limit` (default 100, max 500) rather than a hard-coded
    slice that silently truncated a longer worklist.
    """

    DEFAULT_LIMIT = 100
    MAX_LIMIT = 500

    def _limit(self, request) -> int:
        raw = request.query_params.get("limit")
        if raw is None:
            return self.DEFAULT_LIMIT
        try:
            value = int(raw)
        except (TypeError, ValueError):
            raise ApiError(ErrorCode.INVALID_PARAMETER, "limit must be an integer.") from None
        if value < 1 or value > self.MAX_LIMIT:
            raise ApiError(
                ErrorCode.INVALID_PARAMETER, f"limit must be between 1 and {self.MAX_LIMIT}."
            )
        return value

    @extend_schema(tags=["reconciliation"], responses={200: RemittanceWorklistSerializer(many=True)})
    def get(self, request):
        qs = (
            Remittance.objects.select_related("claim_submission", "claim_submission__case", "claim_submission__payer")
            .prefetch_related("lines")
            .order_by("-received_at")
        )
        tenant_id = getattr(request.user, "tenant_id", None)
        if tenant_id:
            qs = qs.filter(tenant_id=tenant_id)
        page = attach_worklist_context(list(qs[: self._limit(request)]))
        return Response(RemittanceWorklistSerializer(page, many=True).data)


class ReconciliationDetailView(APIView):
    @extend_schema(tags=["reconciliation"], responses={200: RemittanceSerializer})
    def get(self, request, claim_id=None):
        claim = require_parent(Claim, claim_id)
        remittance = _remittance_for_claim(claim)
        if remittance is None:
            return Response(
                {"detail": "No remittance for claim.", "claim_id": str(claim.id)},
                status=status.HTTP_404_NOT_FOUND,
            )
        return Response(RemittanceSerializer(remittance).data)


class ReconciliationRunView(APIView):
    @extend_schema(tags=["reconciliation"], request=None)
    def post(self, request, claim_id=None):
        claim = require_parent(Claim, claim_id)
        profile = get_profile(request)
        data = request.data if isinstance(request.data, dict) else {}
        try:
            if data.get("remittance_id"):
                remittance = Remittance.objects.get(pk=data["remittance_id"])
            else:
                payload = dict(data) if data else {}
                if not payload.get("payment_reference") and not payload.get("remittance_number"):
                    return Response(
                        {"detail": "Provide ERA payload or remittance_id."},
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                payload.setdefault("claim_ref", claim.case_ref)
                remittance = ingest_remittance(payload, tenant=claim.tenant)
            result = run_reconciliation(remittance, actor=profile)
        except (ValueError, Remittance.DoesNotExist) as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(result, status=status.HTTP_201_CREATED)


class ReconciliationPostPaymentView(APIView):
    @extend_schema(tags=["reconciliation"], request=PostPaymentSerializer)
    def post(self, request, claim_id=None):
        claim = require_parent(Claim, claim_id)
        profile = require_actor(request)
        ser = PostPaymentSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        data = ser.validated_data
        remittance = None
        if data.get("remittance_id"):
            remittance = Remittance.objects.filter(pk=data["remittance_id"]).first()
        if remittance is None:
            remittance = _remittance_for_claim(claim)
        if remittance is None:
            return Response({"detail": "No remittance for claim."}, status=404)
        try:
            recon = post_payment(remittance, reviewer=profile, note=data.get("note") or "")
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=400)
        claim.refresh_from_db()
        return Response(
            {
                "claim_status": claim.status,
                "posted_at": recon.posted_at,
                "reconciliation_id": str(recon.id),
            }
        )


class ReconciliationFlagVarianceView(APIView):
    @extend_schema(tags=["reconciliation"], request=FlagVarianceSerializer)
    def post(self, request, claim_id=None):
        claim = require_parent(Claim, claim_id)
        profile = require_actor(request)
        ser = FlagVarianceSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        remittance = _remittance_for_claim(claim)
        if remittance is None:
            return Response({"detail": "No remittance for claim."}, status=404)
        try:
            variance = flag_variance(
                remittance,
                reviewer=profile,
                reason_code=ser.validated_data.get("reason_code"),
                reasoning=ser.validated_data.get("reasoning") or ser.validated_data.get("variance_reason") or "",
                owner_name=ser.validated_data.get("owner_name") or "",
                due_date=ser.validated_data.get("due_date"),
            )
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=400)
        claim.refresh_from_db()
        denial_payload = None
        if variance.routed_to_appeal and variance.appeal_id:
            from apps.denials.models import DenialCase
            from apps.denials.services import denial_fe_payload

            denial_row = (
                DenialCase.objects.filter(appeals__id=variance.appeal_id)
                .prefetch_related("appeals")
                .select_related("case", "case__patient", "payer")
                .first()
            )
            if denial_row is not None:
                denial_payload = denial_fe_payload(denial_row)
        # #region agent log
        import json
        import time
        from pathlib import Path

        try:
            payload = {
                "sessionId": "b083be",
                "runId": "post-fix",
                "hypothesisId": "F",
                "location": "reconciliation/views.py:FlagVarianceView",
                "message": "flag-variance response includes denial for FE upsert",
                "data": {
                    "claim_case_ref": claim.case_ref,
                    "denial_routed": variance.routed_to_appeal,
                    "appeal_id": str(variance.appeal_id) if variance.appeal_id else None,
                    "denial_payload_present": denial_payload is not None,
                    "denial_claimId": (denial_payload or {}).get("claimId"),
                    "denial_id": (denial_payload or {}).get("denial_id"),
                    "denial_status": (denial_payload or {}).get("status"),
                },
                "timestamp": int(time.time() * 1000),
            }
            p = Path("/home/marshy/AST-Work/.cursor/debug-b083be.log")
            p.parent.mkdir(parents=True, exist_ok=True)
            with p.open("a", encoding="utf-8") as f:
                f.write(json.dumps(payload, default=str) + "\n")
        except Exception:
            pass
        # #endregion
        return Response(
            {
                "claim_status": claim.status,
                "variance": VarianceSerializer(variance).data,
                "denial_routed": variance.routed_to_appeal,
                "appeal_id": str(variance.appeal_id) if variance.appeal_id else None,
                # medexa-fe upsertAppealFromRecon(toDenialCase(t.denial)) — without
                # this object the toast still says "routed to denials" via
                # denial_routed, but Denial & Recovery never receives the row.
                "denial": denial_payload,
            }
        )


class ReconciliationReviewDecisionView(APIView):
    @extend_schema(tags=["reconciliation"], request=ReviewAgentDecisionSerializer)
    def post(self, request, claim_id=None):
        claim = require_parent(Claim, claim_id)
        profile = require_actor(request)
        ser = ReviewAgentDecisionSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        remittance = _remittance_for_claim(claim)
        if remittance is None:
            return Response({"detail": "No remittance for claim."}, status=404)
        result = review_agent_decision(
            remittance,
            decision=ser.validated_data["decision"],
            reviewer=profile,
            override_reason=ser.validated_data.get("override_reason") or "",
        )
        return Response(result)


class ReconciliationResolveVarianceView(APIView):
    @extend_schema(tags=["reconciliation"], request=ResolveVarianceSerializer)
    def post(self, request, claim_id=None):
        claim = require_parent(Claim, claim_id)
        profile = require_actor(request)
        ser = ResolveVarianceSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        remittance = _remittance_for_claim(claim)
        if remittance is None:
            return Response({"detail": "No remittance for claim."}, status=404)
        try:
            variance = resolve_variance(
                remittance,
                outcome=ser.validated_data["outcome"],
                reviewer=profile,
                resolved_amount=ser.validated_data.get("resolved_amount"),
            )
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=400)
        claim.refresh_from_db()
        return Response(
            {
                "claim_status": claim.status,
                "variance": VarianceSerializer(variance).data,
                "outcome": variance.status,
            }
        )


class ReconciliationExceptionsView(APIView):
    """WP-86 unmatched-line investigation worklist for a claim's reconciliation."""

    @extend_schema(tags=["reconciliation"], responses={200: ReconExceptionSerializer(many=True)})
    def get(self, request, claim_id=None):
        claim = require_parent(Claim, claim_id)
        remittance = _remittance_for_claim(claim)
        if remittance is None:
            return Response({"detail": "No remittance for claim."}, status=404)
        exceptions = ReconException.objects.filter(
            reconciliation__case=claim
        ).order_by("-created_at")
        return Response(ReconExceptionSerializer(exceptions, many=True).data)


class ReconciliationResolveExceptionView(APIView):
    @extend_schema(tags=["reconciliation"], request=ResolveExceptionSerializer)
    def post(self, request, claim_id=None, exception_id=None):
        require_parent(Claim, claim_id)
        profile = require_actor(request)
        ser = ResolveExceptionSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        exception = ReconException.objects.filter(
            pk=exception_id, reconciliation__case_id=claim_id
        ).first()
        if exception is None:
            return Response({"detail": "Exception not found."}, status=404)
        exception = resolve_exception(
            exception,
            resolution_kind=ser.validated_data["resolution_kind"],
            notes=ser.validated_data.get("notes") or "",
            resolved_by=profile,
        )
        return Response(ReconExceptionSerializer(exception).data)
