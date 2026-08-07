from drf_spectacular.utils import extend_schema
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.claims.exceptions import InvalidClaimTransition
from apps.common.nesting import get_profile
from apps.denials.models import Denial
from apps.denials.serializers import (
    DenialSerializer,
    FromHandoffSerializer,
    ResolveDenialSerializer,
)
from apps.denials.services import (
    create_denial_from_handoff,
    denial_fe_payload,
    resolve_denial,
)
from apps.reconciliation.models import DenialHandoff


class DenialListView(APIView):
    @extend_schema(tags=["denial"], responses={200: DenialSerializer(many=True)})
    def get(self, request):
        profile = get_profile(request)
        qs = Denial.objects.select_related("claim", "claim__patient", "payer").prefetch_related(
            "appeals"
        )
        if profile is not None and getattr(profile, "organization_id", None):
            qs = qs.filter(organization_id=profile.organization_id)
        qs = qs.order_by("-id")[:200]
        return Response(DenialSerializer(qs, many=True).data)


class DenialDetailView(APIView):
    @extend_schema(tags=["denial"], responses={200: DenialSerializer})
    def get(self, request, pk=None):
        denial = (
            Denial.objects.select_related("claim", "claim__patient", "payer")
            .prefetch_related("appeals")
            .filter(pk=pk)
            .first()
        )
        if denial is None:
            return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)
        return Response(DenialSerializer(denial).data)


class DenialFromHandoffView(APIView):
    @extend_schema(tags=["denial"], request=FromHandoffSerializer)
    def post(self, request):
        ser = FromHandoffSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        handoff = DenialHandoff.objects.filter(pk=ser.validated_data["handoff_id"]).first()
        if handoff is None:
            return Response(
                {"detail": "Handoff not found."}, status=status.HTTP_404_NOT_FOUND
            )
        profile = get_profile(request)
        try:
            denial = create_denial_from_handoff(handoff, actor=profile)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(
            {
                "denial": DenialSerializer(denial).data,
                "fe_case": denial_fe_payload(denial),
            }
        )


class DenialResolveView(APIView):
    @extend_schema(tags=["denial"], request=ResolveDenialSerializer)
    def post(self, request, pk=None):
        ser = ResolveDenialSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        denial = (
            Denial.objects.select_related("claim", "payer")
            .prefetch_related("appeals")
            .filter(pk=pk)
            .first()
        )
        if denial is None:
            return Response({"detail": "Not found."}, status=status.HTTP_404_NOT_FOUND)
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
        try:
            result = resolve_denial(
                denial, outcome=ser.validated_data["outcome"], actor=profile
            )
        except (ValueError, InvalidClaimTransition) as exc:
            code = (
                status.HTTP_409_CONFLICT
                if isinstance(exc, InvalidClaimTransition)
                else status.HTTP_400_BAD_REQUEST
            )
            return Response({"detail": str(exc)}, status=code)
        denial.refresh_from_db()
        return Response(
            {
                **result,
                "denial": DenialSerializer(denial).data,
            }
        )
