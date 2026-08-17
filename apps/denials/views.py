from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.claims.exceptions import InvalidClaimTransition
from apps.denials.models import Denial
from apps.denials.serializers import DenialSerializer, ResolveDenialSerializer
from apps.denials.services import resolve_denial
from apps.reconciliation.views import _ensure_reviewer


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
        if tenant_id:
            qs = qs.filter(tenant_id=tenant_id)
        qs = qs.order_by("-created_at")[:200]
        return Response(DenialSerializer(qs, many=True).data)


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
                actor=_ensure_reviewer(request, denial.tenant),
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
