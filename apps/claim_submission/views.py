from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.claim_submission.models import ClaimSubmission
from apps.claim_submission.services import handoff_to_submission, submit_claim_to_dhpo
from apps.claims.models import Claim
from apps.common.nesting import get_profile, require_parent


class SubmissionRunView(APIView):
    """Manual/re-run handoff into submission READY state (no live EDI)."""

    @extend_schema(
        tags=["submission"],
        summary="Handoff claim to submission (READY)",
        request=None,
        responses={201: dict},
    )
    def post(self, request, claim_id=None):
        claim = require_parent(Claim, claim_id)
        actor = get_profile(request)
        submission = handoff_to_submission(
            claim, actor=actor, reason="Manual submission handoff"
        )
        claim.refresh_from_db()
        return Response(
            {
                "id": submission.id,
                "claim": claim.id,
                "status": submission.status,
                "claim_status": claim.status,
            },
            status=status.HTTP_201_CREATED,
        )


class SubmissionDhpoSubmitView(APIView):
    """Scrub + submit READY ClaimSubmission via DHPO transport (sim by default)."""

    @extend_schema(
        tags=["submission"],
        summary="Submit claim to DHPO/eClaimLink (sim or http transport)",
        request=None,
        responses={200: dict},
    )
    def post(self, request, claim_id=None, pk=None):
        claim = require_parent(Claim, claim_id)
        try:
            submission = ClaimSubmission.objects.get(pk=pk, claim=claim)
        except ClaimSubmission.DoesNotExist:
            return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)
        actor = get_profile(request)
        try:
            submission, mode = submit_claim_to_dhpo(submission, actor=actor)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        claim.refresh_from_db()
        return Response(
            {
                "id": submission.id,
                "claim": claim.id,
                "status": submission.status,
                "dhpo_reference": submission.dhpo_reference,
                "rejection_reason": submission.rejection_reason,
                "claim_status": claim.status,
                "transport": mode,
            }
        )
