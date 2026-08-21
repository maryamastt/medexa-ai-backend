"""Encounter API — ProposedCode/AttestedCode/Facility removed."""

from drf_spectacular.utils import extend_schema, extend_schema_view
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from apps.encounters.models import Encounter
from apps.encounters.serializers import (
    AttestEncounterRequestSerializer,
    AttestEncounterResponseSerializer,
    EncounterSerializer,
    ProposeCodesRequestSerializer,
)
from apps.encounters.services import attest_codes


@extend_schema_view(
    create=extend_schema(summary="Create encounter"),
    list=extend_schema(summary="List encounters"),
    retrieve=extend_schema(summary="Get encounter"),
    partial_update=extend_schema(summary="Update encounter"),
)
class EncounterViewSet(viewsets.ModelViewSet):
    queryset = Encounter.objects.select_related("tenant", "patient", "case")
    serializer_class = EncounterSerializer
    http_method_names = ["get", "post", "put", "patch", "head", "options"]
    filterset_fields = ("tenant", "patient", "encounter_type")

    def perform_create(self, serializer):
        visit = serializer.validated_data.get("visit")
        if visit is not None:
            from apps.encounters.gates import EligibilityGateError, assert_eligibility_verified

            assert_eligibility_verified(visit)
            if serializer.validated_data.get("patient") != visit.patient:
                raise EligibilityGateError(visit, "Visit and Encounter patient do not match.")
        serializer.save()

    @extend_schema(
        summary="Propose codes (removed)",
        request=ProposeCodesRequestSerializer,
    )
    @action(detail=True, methods=["post"], url_path="propose-codes")
    def propose_codes(self, request, pk=None):
        return Response(
            {"detail": "ProposedCode was removed; use ServiceOrder / Diagnosis instead."},
            status=status.HTTP_410_GONE,
        )

    @extend_schema(
        summary="Attest encounter codes (confirm/edit/reject)",
        request=AttestEncounterRequestSerializer,
        responses={200: AttestEncounterResponseSerializer},
    )
    @action(detail=True, methods=["post"], url_path="attestation")
    def attestation(self, request, pk=None):
        encounter = self.get_object()
        ser = AttestEncounterRequestSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        items = ser.validated_data.get("items") or []
        generate_claim = ser.validated_data.get("generate_claim", False)
        fire_eligibility = ser.validated_data.get("fire_eligibility", False)

        try:
            result = attest_codes(
                encounter,
                items,
                request=request,
                generate_claim=generate_claim,
                fire_eligibility=fire_eligibility,
            )
            return Response(result, status=status.HTTP_200_OK)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)

    @extend_schema(
        summary="Attest encounter codes alias",
        request=AttestEncounterRequestSerializer,
        responses={200: AttestEncounterResponseSerializer},
    )
    @action(detail=True, methods=["post"], url_path="attest")
    def attest(self, request, pk=None):
        return self.attestation(request, pk=pk)

