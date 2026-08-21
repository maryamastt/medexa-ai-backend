from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.claims.models import Claim
from apps.common.nesting import get_profile, require_parent
from apps.common.tenancy import set_tenant_context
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


def _ensure_reviewer(request, tenant):
    profile = get_profile(request)
    if profile is not None:
        return profile
    from django.contrib.auth import get_user_model
    import uuid

    User = get_user_model()
    set_tenant_context(tenant.id)
    profile, _ = User.objects.get_or_create(
        email="system@medexa.local",
        tenant=tenant,
        defaults={
            "display_name": "System Reviewer",
            "cognito_sub": f"local:system-{uuid.uuid4()}",
        },
    )
    return profile


def _remittance_for_claim(claim):
    return (
        Remittance.objects.filter(claim_submission__claim_id=claim.case_ref)
        .prefetch_related("lines")
        .select_related("claim_submission")
        .order_by("-received_at")
        .first()
    )


class RemittanceWorklistView(APIView):
    @extend_schema(tags=["reconciliation"], responses={200: RemittanceWorklistSerializer(many=True)})
    def get(self, request):
        qs = (
            Remittance.objects.select_related("claim_submission", "claim_submission__case", "claim_submission__payer")
            .prefetch_related("lines")
            .order_by("-received_at")
        )
        tenant_id = getattr(request.user, "tenant_id", None) or getattr(
            request.user, "organization_id", None
        )
        if tenant_id:
            qs = qs.filter(tenant_id=tenant_id)
        page = attach_worklist_context(list(qs[:200]))
        return Response(RemittanceWorklistSerializer(page, many=True).data)

# interface AuthenticatedRequest extends Request {
#   user?: {
#     tenantId?: string;
#     organizationId?: string;
#   };
# }

# export async function getRemittanceWorklist(
#   req: AuthenticatedRequest, 
#   res: Response
# ): Promise<Response> {
#   try {
#     const tenantId = req.user?.tenantId ?? req.user?.organizationId;

#     const remittances = await prisma.remittance.findMany({
#       where: {
#         ...(tenantId ? { tenantId } : {})
#       },
#       include: {
#         claimSubmission: {
#           include: {
#             case: true,
#             payer: true,
#           }
#         },
#         lines: true,
#       },
#       orderBy: {
#         receivedAt: 'desc',
#       },
#       take: 200, // list(qs[:200])
#     });
#     const enrichedPage = await attachWorklistContext(remittances);
#     // Zod serialization/validation (replaces DRF Serializer(many=True).data)
#     const serializedData: RemittanceWorklistDTO[] = RemittanceWorklistOutputSchema.array().parse(enrichedPage);
#     return res.status(200).json(serializedData);
#   } catch (error) {
#     return res.status(500).json({ message: 'Internal Server Error' });
#   }
# }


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
        profile = get_profile(request)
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
                "payment_status": claim.payment_status,
                "posted_at": recon.posted_at,
                "reconciliation_id": str(recon.id),
            }
        )


class ReconciliationFlagVarianceView(APIView):
    @extend_schema(tags=["reconciliation"], request=FlagVarianceSerializer)
    def post(self, request, claim_id=None):
        claim = require_parent(Claim, claim_id)
        profile = _ensure_reviewer(request, claim.tenant)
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
        if variance.appeal_id:
            from apps.denials.models import DenialCase
            from apps.denials.services import denial_fe_payload

            denial = DenialCase.objects.filter(appeals__id=variance.appeal_id).first()
            if denial is not None:
                denial_payload = denial_fe_payload(denial)
        appeal_display_id = (
            denial_payload.get("id")
            if denial_payload
            else (str(variance.appeal_id) if variance.appeal_id else None)
        )
        return Response(
            {
                "claim_status": claim.status,
                "payment_status": claim.payment_status,
                "variance": VarianceSerializer(variance).data,
                "denial_routed": variance.routed_to_appeal,
                "appeal_id": appeal_display_id,
                "denial": denial_payload,
            }
        )


class ReconciliationReviewDecisionView(APIView):
    @extend_schema(tags=["reconciliation"], request=ReviewAgentDecisionSerializer)
    def post(self, request, claim_id=None):
        claim = require_parent(Claim, claim_id)
        profile = _ensure_reviewer(request, claim.tenant)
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
        profile = _ensure_reviewer(request, claim.tenant)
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
                "payment_status": claim.payment_status,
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
        claim = require_parent(Claim, claim_id)
        profile = _ensure_reviewer(request, claim.tenant)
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
