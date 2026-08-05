from django.utils import timezone
from drf_spectacular.utils import OpenApiExample, extend_schema, extend_schema_view
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.claims.exceptions import ClaimAssemblyError, InvalidClaimTransition
from apps.claims.models import Claim, Patient, Payer
from apps.claims.serializers import (
    AttestEncounterSerializer,
    ClaimSerializer,
    ClaimTransitionSerializer,
    GenerateClaimSerializer,
    PatientSerializer,
    PayerSerializer,
)
from apps.claims.services.assembly import claim_assembly_service
from apps.claims.services.status import claim_status_service
from apps.encounters import services as encounter_services
from apps.encounters.models import AttestedCode, Encounter, ProposedCode


def _actor(request):
    user = getattr(request, "user", None)
    if user is not None and getattr(user, "is_authenticated", False):
        return user
    return None


@extend_schema_view(
    create=extend_schema(
        summary="Create patient in a facility",
        description=(
            "ALP-67 / ijaza Add Patient. Requires organization + facility. "
            "Optional payer + member_id creates Coverage."
        ),
        examples=[
            OpenApiExample(
                "Ijaza patient",
                value={
                    "organization": 1,
                    "facility": 1,
                    "mrn": "MRN-220486",
                    "first_name": "Fatima",
                    "last_name": "Al Mansouri",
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
    queryset = Patient.objects.select_related("organization", "facility").prefetch_related(
        "coverages__payer"
    )
    serializer_class = PatientSerializer
    http_method_names = ["get", "post", "put", "patch", "head", "options"]
    filterset_fields = ("organization", "facility", "is_active")
    search_fields = ("mrn", "first_name", "last_name", "emirates_id")


@extend_schema_view(
    list=extend_schema(summary="List payers"),
    retrieve=extend_schema(summary="Get payer"),
    create=extend_schema(summary="Create payer (ALP-68)"),
    partial_update=extend_schema(summary="Patch payer"),
    update=extend_schema(summary="Replace payer (PUT)"),
)
class PayerViewSet(viewsets.ModelViewSet):
    queryset = Payer.objects.all()
    serializer_class = PayerSerializer
    http_method_names = ["get", "post", "put", "patch", "head", "options"]
    filterset_fields = ("is_active", "country")
    search_fields = ("code", "name")


@extend_schema_view(
    list=extend_schema(summary="List claims (ijaza /claims queue)"),
    retrieve=extend_schema(summary="Claim detail with lines + journey history"),
)
class ClaimViewSet(viewsets.ReadOnlyModelViewSet):
    queryset = (
        Claim.objects.select_related(
            "organization", "facility", "patient", "payer", "coverage", "encounter"
        )
        .prefetch_related("lines", "status_history")
        .order_by("-created_at")
    )
    serializer_class = ClaimSerializer
    filterset_fields = ("organization", "facility", "patient", "payer", "status", "claim_type")
    search_fields = ("claim_number", "procedure_summary", "patient__first_name", "patient__last_name")
    lookup_field = "pk"

    def get_object(self):
        """Allow lookup by pk or claim_number (CLM-1001)."""
        lookup = self.kwargs.get(self.lookup_url_kwarg or self.lookup_field)
        qs = self.filter_queryset(self.get_queryset())
        if str(lookup).upper().startswith("CLM-"):
            return qs.get(claim_number__iexact=lookup)
        return super().get_object()

    @extend_schema(
        summary="Transition claim status (ALP-71 FSM)",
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
            )
        except InvalidClaimTransition as exc:
            return Response(
                {"detail": exc.message, "code": exc.code, "allowed": sorted(
                    claim_status_service.allowed_targets(claim.status)
                )},
                status=status.HTTP_400_BAD_REQUEST,
            )
        claim.refresh_from_db()
        return Response(ClaimSerializer(claim).data)


class GenerateClaimFromEncounterView(APIView):
    """ALP-72 — POST /api/claims/generate-from-encounter/"""

    @extend_schema(
        summary="Generate claim from attested encounter",
        request=GenerateClaimSerializer,
        responses={201: ClaimSerializer, 200: ClaimSerializer},
    )
    def post(self, request):
        ser = GenerateClaimSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        try:
            encounter = Encounter.objects.select_related(
                "patient", "facility", "organization"
            ).get(pk=ser.validated_data["encounter"])
        except Encounter.DoesNotExist:
            return Response({"detail": "Encounter not found."}, status=404)

        try:
            claim, created = claim_assembly_service.create_from_attested_encounter(
                encounter,
                actor=_actor(request),
                fire_eligibility=ser.validated_data.get("fire_eligibility", True),
                unit_price_default=ser.validated_data.get("unit_price_default"),
            )
        except ClaimAssemblyError as exc:
            return Response(
                {"detail": exc.message, "code": exc.code},
                status=status.HTTP_400_BAD_REQUEST,
            )

        claim = (
            Claim.objects.select_related("patient", "payer", "facility")
            .prefetch_related("lines", "status_history")
            .get(pk=claim.pk)
        )
        return Response(
            ClaimSerializer(claim).data,
            status=status.HTTP_201_CREATED if created else status.HTTP_200_OK,
        )


class AttestEncounterView(APIView):
    """
    POST /api/encounters/{id}/attestation/ (canonical)
    POST /api/encounters/{id}/attest/ (alias)
    Clinician confirms/edits/rejects proposed codes → AttestedCode → optional claim.
    """

    @extend_schema(
        summary="Attest encounter codes and optionally generate claim",
        description=(
            "Canonical path: `POST /api/encounters/{id}/attestation/`. "
            "Alias: `POST /api/encounters/{id}/attest/`.\n\n"
            "Preferred body uses `items[]` with status "
            "`accepted` | `modified` | `rejected`. "
            "Requires at least one confirmed ICD10 diagnosis and one confirmed CPT "
            "procedure. On success sets encounter to `attested` and, by default, "
            "assembles a claim (`generate_claim=true`).\n\n"
            "Legacy body `accept_all` / `code_ids` remains supported."
        ),
        request=AttestEncounterSerializer,
        responses={200: ClaimSerializer},
        examples=[
            OpenApiExample(
                "Attest with items",
                value={
                    "items": [
                        {"proposed_code_id": 1, "status": "accepted"},
                        {
                            "proposed_code_id": 2,
                            "status": "modified",
                            "code": "97112",
                            "description": "Neuromuscular reeducation",
                        },
                        {"proposed_code_id": 3, "status": "rejected"},
                    ],
                    "generate_claim": True,
                    "fire_eligibility": True,
                },
                request_only=True,
            ),
            OpenApiExample(
                "Legacy accept_all",
                value={
                    "accept_all": True,
                    "generate_claim": True,
                    "fire_eligibility": True,
                },
                request_only=True,
            ),
        ],
    )
    def post(self, request, pk: int):
        try:
            encounter = Encounter.objects.select_related(
                "patient", "facility", "organization", "clinician"
            ).prefetch_related("proposed_codes").get(pk=pk)
        except Encounter.DoesNotExist:
            return Response({"detail": "Encounter not found."}, status=404)

        ser = AttestEncounterSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        data = ser.validated_data
        actor = _actor(request)

        if data.get("items") is not None:
            items = _attest_items_from_payload(encounter, data["items"])
            if isinstance(items, Response):
                return items
        else:
            items = _attest_items_from_legacy(encounter, data)
            if isinstance(items, Response):
                return items

        try:
            attested = encounter_services.attest_codes(
                encounter, items=items, request=request
            )
        except ValueError as exc:
            return Response(
                {"detail": str(exc)},
                status=status.HTTP_400_BAD_REQUEST,
            )

        encounter.refresh_from_db()

        claim_data = None
        if data.get("generate_claim", True):
            try:
                claim, created = claim_assembly_service.create_from_attested_encounter(
                    encounter,
                    actor=actor,
                    fire_eligibility=data.get("fire_eligibility", True),
                )
                claim = (
                    Claim.objects.select_related("patient", "payer", "facility")
                    .prefetch_related("lines", "status_history")
                    .get(pk=claim.pk)
                )
                claim_data = ClaimSerializer(claim).data
                claim_data["_created"] = created
            except ClaimAssemblyError as exc:
                return Response(
                    {
                        "detail": exc.message,
                        "code": exc.code,
                        "encounter_status": Encounter.Status.ATTESTED,
                        "hint": "Fix patient Emirates ID / active coverage, then call generate-from-encounter.",
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )

        return Response(
            {
                "encounter_id": encounter.id,
                "encounter_status": encounter.status,
                "attested_count": len(attested),
                "claim": claim_data,
            },
            status=status.HTTP_200_OK,
        )


def _attest_items_from_payload(encounter: Encounter, payload_items: list[dict]):
    """Build attest_codes items from items[] (accepted | modified | rejected)."""
    open_by_id = {
        p.id: p
        for p in encounter.proposed_codes.filter(status=ProposedCode.Status.PROPOSED)
    }
    items = []
    for item in payload_items:
        pc_id = item["proposed_code_id"]
        proposed = open_by_id.get(pc_id)
        if proposed is None:
            if encounter.proposed_codes.filter(pk=pc_id).exists():
                return Response(
                    {
                        "detail": (
                            f"Proposed code {pc_id} is not open for attestation."
                        )
                    },
                    status=status.HTTP_400_BAD_REQUEST,
                )
            return Response(
                {"detail": f"Proposed code {pc_id} not found on this encounter."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        items.append(
            {
                "proposed_code_id": pc_id,
                "code_system": item["code_system"],
                "code": item["code"],
                "description": item.get("description", proposed.description),
                "status": item["status"],
            }
        )
    if not items:
        return Response(
            {"detail": "No proposed codes to attest."},
            status=status.HTTP_400_BAD_REQUEST,
        )
    return items


def _attest_items_from_legacy(encounter: Encounter, data: dict):
    """Legacy accept_all / code_ids → all selected open proposals as accepted."""
    proposed_qs = encounter.proposed_codes.filter(status=ProposedCode.Status.PROPOSED)
    if not data.get("accept_all", True):
        proposed_qs = proposed_qs.filter(id__in=data.get("code_ids") or [])
    proposed = list(proposed_qs)
    if not proposed:
        return Response(
            {"detail": "No proposed codes to attest."},
            status=status.HTTP_400_BAD_REQUEST,
        )
    return [
        {
            "proposed_code_id": p.id,
            "code_system": p.code_system,
            "code": p.code,
            "description": p.description,
            "status": AttestedCode.Status.ACCEPTED,
        }
        for p in proposed
    ]
