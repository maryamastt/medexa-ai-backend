from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.claims.exceptions import InvalidClaimTransition
from apps.claims.models import Claim
from apps.common.nesting import get_profile, require_parent
from apps.reconciliation.models import Remittance
from apps.reconciliation.serializers import (
    DenialHandoffSerializer,
    FlagVarianceSerializer,
    LedgerEntrySerializer,
    PostPaymentSerializer,
    ReconciliationReviewSerializer,
    RemittanceSerializer,
)
from apps.reconciliation.services import flag_variance, post_payment, run_reconciliation


class ReconciliationDetailView(APIView):
    """GET latest remittance + lines + payment_status for a claim."""

    @extend_schema(tags=["reconciliation"], responses={200: RemittanceSerializer})
    def get(self, request, claim_id=None):
        claim = require_parent(Claim, claim_id)
        remittance = (
            Remittance.objects.filter(claim=claim)
            .prefetch_related("lines")
            .order_by("-id")
            .first()
        )
        if remittance is None:
            return Response(
                {"detail": "No remittance for claim.", "claim_id": claim.id},
                status=status.HTTP_404_NOT_FOUND,
            )
        return Response(RemittanceSerializer(remittance).data)


class ReconciliationRunView(APIView):
    """
    POST body (optional ERA JSON):
      remittance_number, claim_ref, payer_code, paid_at, lines[...]
    Or {\"remittance_id\": N} to re-run an existing remittance.
    """

    @extend_schema(tags=["reconciliation"], request=None)
    def post(self, request, claim_id=None):
        claim = require_parent(Claim, claim_id)
        profile = get_profile(request)
        data = request.data if isinstance(request.data, dict) else {}
        try:
            if data.get("remittance_id"):
                remittance = Remittance.objects.get(pk=data["remittance_id"])
                result = run_reconciliation(
                    claim=claim, remittance=remittance, actor=profile
                )
            else:
                payload = dict(data) if data else None
                if payload is None or not payload.get("remittance_number"):
                    return Response(
                        {
                            "detail": "Provide ERA payload (remittance_number, payer_code, lines) "
                            "or remittance_id."
                        },
                        status=status.HTTP_400_BAD_REQUEST,
                    )
                if not payload.get("claim_ref"):
                    payload["claim_ref"] = claim.claim_number
                result = run_reconciliation(claim=claim, payload=payload, actor=profile)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        except InvalidClaimTransition as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_409_CONFLICT)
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
            remittance = Remittance.objects.filter(
                pk=data["remittance_id"], claim=claim
            ).first()
        if remittance is None:
            remittance = (
                Remittance.objects.filter(claim=claim).order_by("-id").first()
            )
        if remittance is None:
            return Response(
                {"detail": "No remittance for claim."},
                status=status.HTTP_404_NOT_FOUND,
            )
        try:
            entries = post_payment(
                remittance,
                actor=profile,
                as_write_off=data.get("as_write_off", False),
                note=data.get("note") or "",
            )
        except (ValueError, InvalidClaimTransition) as exc:
            code = (
                status.HTTP_409_CONFLICT
                if isinstance(exc, InvalidClaimTransition)
                else status.HTTP_400_BAD_REQUEST
            )
            return Response({"detail": str(exc)}, status=code)
        claim.refresh_from_db()
        return Response(
            {
                "claim_status": claim.status,
                "entries": LedgerEntrySerializer(entries, many=True).data,
            }
        )


class ReconciliationFlagVarianceView(APIView):
    @extend_schema(tags=["reconciliation"], request=FlagVarianceSerializer)
    def post(self, request, claim_id=None):
        claim = require_parent(Claim, claim_id)
        profile = get_profile(request)
        if profile is None:
            from django.contrib.auth import get_user_model

            User = get_user_model()
            profile, _ = User.objects.get_or_create(
                email="system@medexa.local",
                defaults={
                    "full_name": "System Reviewer",
                    "role": "reviewer",
                    "is_staff": True,
                },
            )
        ser = FlagVarianceSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        remittance = Remittance.objects.filter(claim=claim).order_by("-id").first()
        if remittance is None:
            return Response(
                {"detail": "No remittance for claim."},
                status=status.HTTP_404_NOT_FOUND,
            )
        try:
            review, handoff = flag_variance(
                remittance,
                variance_reason=ser.validated_data["variance_reason"],
                reasoning=ser.validated_data.get("reasoning") or "",
                reviewer=profile,
            )
        except (ValueError, InvalidClaimTransition) as exc:
            code = (
                status.HTTP_409_CONFLICT
                if isinstance(exc, InvalidClaimTransition)
                else status.HTTP_400_BAD_REQUEST
            )
            return Response({"detail": str(exc)}, status=code)
        claim.refresh_from_db()
        out = {
            "claim_status": claim.status,
            "review": ReconciliationReviewSerializer(review).data,
            "handoff": DenialHandoffSerializer(handoff).data if handoff else None,
        }
        return Response(out)
