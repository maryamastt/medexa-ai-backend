from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.claims.exceptions import InvalidClaimTransition
from apps.denials.models import Denial
from apps.denials.serializers import DenialSerializer, ResolveDenialSerializer
from apps.common.nesting import require_actor
from apps.denials.services import resolve_denial


class DenialListView(APIView):
    @extend_schema(tags=["denial"], responses={200: DenialSerializer(many=True)})
    def get(self, request):
        from apps.common.nesting import get_profile

        profile = get_profile(request)
        qs = Denial.objects.select_related("case", "case__patient", "payer").prefetch_related(
            "appeals"
        )
        tenant_id = getattr(profile, "tenant_id", None) or getattr(
            profile, "organization_id", None
        )
        # #region agent log
        import json
        import time
        from pathlib import Path

        total_before = qs.count()
        # #endregion
        if tenant_id:
            qs = qs.filter(tenant_id=tenant_id)
        qs = qs.order_by("-created_at")[:200]
        data = DenialSerializer(qs, many=True).data
        # #region agent log
        try:
            payload = {
                "sessionId": "b083be",
                "runId": "pre-fix",
                "hypothesisId": "A",
                "location": "denials/views.py:DenialListView.get",
                "message": "denials list tenant filter",
                "data": {
                    "profile_present": profile is not None,
                    "profile_tenant_id": str(tenant_id) if tenant_id else None,
                    "total_denials_unfiltered": total_before,
                    "returned_count": len(data),
                    "returned_claim_ids": [row.get("claim_id") for row in data[:20]],
                    "returned_statuses": [row.get("status") for row in data[:20]],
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
        return Response(data)


class DenialResolveView(APIView):
    @extend_schema(tags=["denial"], request=ResolveDenialSerializer)
    def post(self, request, pk=None):
        ser = ResolveDenialSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        denial = (
            Denial.objects.select_related("case", "payer")
            .prefetch_related("appeals")
            .filter(pk=pk)
            .first()
        )
        if denial is None:
            return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)
        try:
            result = resolve_denial(
                denial,
                outcome=ser.validated_data["outcome"],
                actor=require_actor(request),
            )
        except (ValueError, InvalidClaimTransition) as exc:
            code = (
                status.HTTP_409_CONFLICT
                if isinstance(exc, InvalidClaimTransition)
                else status.HTTP_400_BAD_REQUEST
            )
            return Response({"detail": str(exc)}, status=code)
        denial.refresh_from_db()
        return Response({**result, "denial": DenialSerializer(denial).data})
