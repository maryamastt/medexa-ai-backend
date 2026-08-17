from drf_spectacular.utils import OpenApiExample, extend_schema, extend_schema_view
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.claims.exceptions import InvalidClaimTransition
from apps.claims.models import Claim, Patient, Payer
from apps.claims.serializers import (
    AttestEncounterSerializer,
    ClaimSerializer,
    ClaimTransitionSerializer,
    GenerateClaimSerializer,
    PatientSerializer,
    PayerSerializer,
)
from apps.claims.services.status import claim_status_service
from apps.encounters.models import Encounter


def _actor(request):
    user = getattr(request, "user", None)
    if user is not None and getattr(user, "is_authenticated", False):
        return user
    return None


@extend_schema_view(
    create=extend_schema(
        summary="Create patient",
        description="Requires tenant. Optional payer + member_id creates Coverage.",
        examples=[
            OpenApiExample(
                "Patient",
                value={
                    "tenant": "00000000-0000-0000-0000-000000000001",
                    "mrn": "MRN-220486",
                    "full_name": "Fatima Al Mansouri",
                    "date_of_birth": "1988-04-12",
                    "gender": "F",
                    "emirates_id": "784-1988-1234567-1",
                    "nationality": "AE",
                    "phone": "+971500000000",
                    "payer_code": "DAMAN",
                    "member_id": "DAM-998877",
                },
                request_only=True,
            )
        ],
    ),
    list=extend_schema(summary="List patients"),
    retrieve=extend_schema(summary="Get patient"),
    partial_update=extend_schema(summary="Patch patient"),
    update=extend_schema(summary="Replace patient (PUT)"),
)
class PatientViewSet(viewsets.ModelViewSet):
    queryset = Patient.objects.select_related("tenant").prefetch_related("coverages__payer")
    serializer_class = PatientSerializer
    http_method_names = ["get", "post", "put", "patch", "head", "options"]
    filterset_fields = ("tenant",)
    search_fields = ("mrn",)


@extend_schema_view(
    list=extend_schema(summary="List payers"),
    retrieve=extend_schema(summary="Get payer"),
    create=extend_schema(summary="Create payer"),
    partial_update=extend_schema(summary="Patch payer"),
    update=extend_schema(summary="Replace payer (PUT)"),
)
class PayerViewSet(viewsets.ModelViewSet):
    queryset = Payer.objects.all()
    serializer_class = PayerSerializer
    http_method_names = ["get", "post", "put", "patch", "head", "options"]
    filterset_fields = ("active", "type")
    search_fields = ("payer_code", "name")


@extend_schema_view(
    list=extend_schema(summary="List claims / cases"),
    retrieve=extend_schema(summary="Claim/case detail with service lines + status history"),
)
class ClaimViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = (
        Claim.objects.select_related("tenant", "patient", "payer", "coverage", "encounter")
        .prefetch_related("service_lines", "status_history")
        .order_by("-created_at")
    )
    serializer_class = ClaimSerializer
    filterset_fields = (
        "tenant",
        "patient",
        "payer",
        "status",
        "workflow_step",
        "review_status",
        "submission_status",
    )
    search_fields = ("case_ref", "service_summary")
    lookup_field = "pk"

    def get_object(self):
        lookup = self.kwargs.get(self.lookup_url_kwarg or self.lookup_field)
        qs = self.filter_queryset(self.get_queryset())
        if str(lookup).upper().startswith("CLM-") or str(lookup).upper().startswith("CASE-"):
            return qs.get(case_ref__iexact=lookup)
        return super().get_object()

    @extend_schema(
        summary="Transition case status axis",
        request=ClaimTransitionSerializer,
        responses={200: ClaimSerializer},
    )
    @action(detail=True, methods=["post"], url_path="transition")
    def transition(self, request, pk=None):
        claim = self.get_object()
        ser = ClaimTransitionSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        try:
            claim_status_service.transition(
                claim,
                to_status=ser.validated_data["to_status"],
                actor=_actor(request),
                reason=ser.validated_data.get("reason") or "",
                source="api",
                field=ser.validated_data.get("field") or "status",
            )
        except InvalidClaimTransition as exc:
            return Response(
                {
                    "detail": exc.message,
                    "code": exc.code,
                    "allowed": sorted(claim_status_service.allowed_targets(claim.status)),
                },
                status=status.HTTP_400_BAD_REQUEST,
            )
        claim.refresh_from_db()
        return Response(ClaimSerializer(claim).data)


class GenerateClaimFromEncounterView(APIView):
    """POST generate-from-encounter — assembly service may be stubbed."""

    @extend_schema(
        summary="Generate claim from encounter",
        request=GenerateClaimSerializer,
        responses={201: ClaimSerializer, 400: None},
    )
    def post(self, request):
        ser = GenerateClaimSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        try:
            Encounter.objects.get(pk=ser.validated_data["encounter"])
        except Encounter.DoesNotExist:
            return Response({"detail": "Encounter not found."}, status=404)
        return Response(
            {
                "detail": "Claim assembly from encounter is not wired to the new schema yet.",
            },
            status=status.HTTP_410_GONE,
        )


class AttestEncounterView(APIView):
    """Attest encounter codes (confirm/edit/reject) — creates Diagnoses and ServiceOrders."""

    @extend_schema(
        summary="Attest encounter codes",
        request=AttestEncounterSerializer,
    )
    def post(self, request, pk):
        try:
            encounter = Encounter.objects.get(pk=pk)
        except Encounter.DoesNotExist:
            return Response({"detail": "Encounter not found."}, status=status.HTTP_404_NOT_FOUND)

        from apps.encounters.services import attest_codes

        items = request.data.get("items") or []
        generate_claim = request.data.get("generate_claim", False)
        fire_eligibility = request.data.get("fire_eligibility", False)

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

