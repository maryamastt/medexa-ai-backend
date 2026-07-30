from drf_spectacular.utils import OpenApiExample, extend_schema, extend_schema_view
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from apps.accounts.models import Facility, User
from apps.accounts.permissions import IsAdmin, IsAuthenticatedIfAuthEnabled, IsClinicianOrAdmin
from apps.claims.models import Claim, ClaimLine, ClaimStatusHistory, Patient, Payer
from apps.claims.serializers import (
    ClaimLineSerializer,
    ClaimSerializer,
    ClaimStatusHistorySerializer,
    PatientSerializer,
    PayerSerializer,
)
from apps.claims.services import generate_claim_from_encounter
from apps.common.nesting import NestedViewMixin, require_parent
from apps.encounters.models import Encounter


@extend_schema_view(
    create=extend_schema(
        tags=["patient"],
        summary="Create patient in a facility",
        description=(
            "Nested under `/organization/{org_id}/facility/{facility_id}/patient/`. "
            "Optional payer + member_id creates coverage."
        ),
        examples=[
            OpenApiExample(
                "Ijaza patient",
                value={
                    "mrn": "MRN-220486",
                    "first_name": "Fatima",
                    "last_name": "Al Mansouri",
                    "date_of_birth": "1988-04-12",
                    "gender": "F",
                    "emirates_id": "784-1988-1234567-1",
                    "payer_code": "DAMAN",
                    "member_id": "DAM-998877",
                },
                request_only=True,
            )
        ],
    ),
    list=extend_schema(tags=["patient"], summary="List patients in facility"),
    retrieve=extend_schema(tags=["patient"], summary="Get patient"),
    partial_update=extend_schema(tags=["patient"], summary="Update patient"),
)
class PatientViewSet(NestedViewMixin, viewsets.ModelViewSet):
    queryset = Patient.objects.select_related("organization", "facility").prefetch_related(
        "coverages__payer"
    )
    serializer_class = PatientSerializer
    http_method_names = ["get", "post", "patch", "head", "options"]
    parent_lookups = {
        "org_id": "organization_id",
        "facility_id": "facility_id",
    }
    search_fields = ("mrn", "first_name", "last_name", "emirates_id")

    def get_permissions(self):
        if self.action == "partial_update":
            return [IsAdmin()]
        if self.action in ("create", "list", "retrieve"):
            return [IsClinicianOrAdmin()]
        return [IsAuthenticatedIfAuthEnabled()]

    def get_queryset(self):
        qs = super().get_queryset()
        user = self.request.user
        if user.is_authenticated and user.role != User.Role.ADMIN and not user.is_superuser:
            return qs.filter(organization_id=user.organization_id)
        if user.is_authenticated and user.role == User.Role.ADMIN and not user.is_superuser:
            return qs.filter(organization_id=user.organization_id)
        return qs

    def perform_create(self, serializer):
        org_id = self.kwargs["org_id"]
        facility_id = self.kwargs["facility_id"]
        facility = require_parent(Facility, facility_id, organization_id=org_id)
        serializer.save(organization_id=org_id, facility=facility)


@extend_schema_view(
    create=extend_schema(tags=["payer"], summary="Create payer"),
    list=extend_schema(tags=["payer"], summary="List payers"),
    retrieve=extend_schema(tags=["payer"], summary="Get payer"),
    partial_update=extend_schema(tags=["payer"], summary="Update payer"),
)
class PayerViewSet(viewsets.ModelViewSet):
    queryset = Payer.objects.all()
    serializer_class = PayerSerializer
    http_method_names = ["get", "post", "patch", "head", "options"]
    search_fields = ("code", "name")
    filterset_fields = ("is_active", "country")

    def get_permissions(self):
        if self.action in ("list", "retrieve"):
            return [IsAuthenticatedIfAuthEnabled()]
        return [IsAdmin()]


@extend_schema_view(
    list=extend_schema(tags=["claim"], summary="List claims for encounter"),
    retrieve=extend_schema(tags=["claim"], summary="Get claim"),
    partial_update=extend_schema(tags=["claim"], summary="Update claim status/fields"),
    create=extend_schema(
        tags=["claim"],
        summary="Generate claim for encounter",
        description="Creates claim from attested codes (same as generate-claim action).",
    ),
)
class EncounterClaimViewSet(NestedViewMixin, viewsets.ModelViewSet):
    """Claim nested under `/patient/{id}/encounter/{id}/claim/`."""

    queryset = Claim.objects.select_related(
        "payer", "patient", "facility", "organization", "coverage", "encounter"
    ).prefetch_related("lines")
    serializer_class = ClaimSerializer
    http_method_names = ["get", "post", "patch", "head", "options"]
    parent_lookups = {
        "patient_id": "patient_id",
        "encounter_id": "encounter_id",
    }
    permission_classes = [IsAdmin]

    def create(self, request, *args, **kwargs):
        encounter = require_parent(
            Encounter,
            self.kwargs["encounter_id"],
            patient_id=self.kwargs["patient_id"],
        )
        try:
            claim = generate_claim_from_encounter(encounter, request=request)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(
            ClaimSerializer(claim).data, status=status.HTTP_201_CREATED
        )


@extend_schema_view(
    list=extend_schema(tags=["claim"], summary="List claim lines"),
    retrieve=extend_schema(tags=["claim"], summary="Get claim line"),
    create=extend_schema(tags=["claim"], summary="Add claim line"),
    partial_update=extend_schema(tags=["claim"], summary="Update claim line"),
)
class ClaimLineViewSet(NestedViewMixin, viewsets.ModelViewSet):
    queryset = ClaimLine.objects.select_related("claim")
    serializer_class = ClaimLineSerializer
    http_method_names = ["get", "post", "patch", "head", "options"]
    parent_lookups = {"claim_id": "claim_id"}

    def perform_create(self, serializer):
        filters = {}
        if "patient_id" in self.kwargs:
            filters["patient_id"] = self.kwargs["patient_id"]
        if "encounter_id" in self.kwargs:
            filters["encounter_id"] = self.kwargs["encounter_id"]
        claim = require_parent(Claim, self.kwargs["claim_id"], **filters)
        serializer.save(claim=claim)


@extend_schema_view(
    list=extend_schema(tags=["claim"], summary="List claim status history"),
    retrieve=extend_schema(tags=["claim"], summary="Get status history entry"),
)
class ClaimStatusHistoryViewSet(NestedViewMixin, viewsets.ReadOnlyModelViewSet):
    queryset = ClaimStatusHistory.objects.select_related("claim", "changed_by")
    serializer_class = ClaimStatusHistorySerializer
    parent_lookups = {"claim_id": "claim_id"}
