from drf_spectacular.utils import OpenApiExample, extend_schema, extend_schema_view
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.response import Response

from apps.accounts.models import User
from apps.accounts.permissions import IsAdmin, IsAuthenticatedIfAuthEnabled, IsClinicianOrAdmin
from apps.claims.models import Patient
from apps.claims.serializers import ClaimSerializer
from apps.claims.services import generate_claim_from_encounter
from apps.common.nesting import NestedViewMixin, get_current_user, require_parent
from apps.encounters.models import AttestedCode, ClinicalFact, Encounter, ProposedCode
from apps.encounters.serializers import (
    AttestCodesSerializer,
    AttestedCodeSerializer,
    ClinicalFactSerializer,
    EncounterSerializer,
    ProposeCodesSerializer,
    ProposedCodeSerializer,
)
from apps.encounters.services import attest_codes, propose_codes

@extend_schema_view(
    create=extend_schema(
        tags=["encounter"],
        summary="Start / save encounter for patient",
        description=(
            "Nested under `/patient/{patient_id}/encounter/`. "
            "Stores transcript and optional ICD10/CPT as proposed_codes."
        ),
        examples=[
            OpenApiExample(
                "Ijaza encounter",
                value={
                    "transcript": (
                        "Physician: What brings you in today?\n"
                        "Patient: Left shoulder pain for three months."
                    ),
                    "started_at": "2026-07-29T10:00:00+04:00",
                    "ended_at": "2026-07-29T10:12:00+04:00",
                    "codes": [
                        {
                            "code_system": "ICD10",
                            "code": "M25.512",
                            "description": "Pain in left shoulder",
                            "start_time": "00:01:12",
                            "end_time": "00:01:28",
                            "confidence": 0.92,
                        },
                        {
                            "code_system": "CPT",
                            "code": "97110",
                            "description": "Therapeutic exercises",
                            "start_time": "00:04:00",
                            "end_time": "00:08:30",
                            "confidence": 0.88,
                        },
                    ],
                },
                request_only=True,
            )
        ],
    ),
    list=extend_schema(tags=["encounter"], summary="List encounters for patient"),
    retrieve=extend_schema(tags=["encounter"], summary="Get encounter"),
    partial_update=extend_schema(
        tags=["encounter"], summary="Update encounter transcript/codes"
    ),
)
class EncounterViewSet(NestedViewMixin, viewsets.ModelViewSet):
    queryset = Encounter.objects.select_related(
        "patient", "clinician", "facility", "organization"
    ).prefetch_related("proposed_codes", "attested_codes", "patient__coverages__payer")
    serializer_class = EncounterSerializer
    http_method_names = ["get", "post", "patch", "head", "options"]
    parent_lookups = {"patient_id": "patient_id"}
    filterset_fields = ("status", "facility", "organization")

    def get_permissions(self):
        if self.action in ("propose_codes_action", "generate_claim_action", "partial_update"):
            return [IsAdmin()]
        if self.action in ("create", "list", "retrieve", "attest_action"):
            return [IsClinicianOrAdmin()]
        return [IsAuthenticatedIfAuthEnabled()]

    def get_queryset(self):
        qs = super().get_queryset()
        user = self.request.user
        if user.is_authenticated and not user.is_superuser and user.organization_id:
            return qs.filter(organization_id=user.organization_id)
        return qs

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        if "patient_id" in self.kwargs:
            ctx["patient"] = require_parent(Patient, self.kwargs["patient_id"])
        return ctx

    def perform_create(self, serializer):
        patient = require_parent(Patient, self.kwargs["patient_id"])
        serializer.save(patient=patient)

    @extend_schema(
        tags=["encounter"],
        summary="Propose codes (and optional clinical facts)",
        request=ProposeCodesSerializer,
        responses={200: EncounterSerializer},
    )
    @action(detail=True, methods=["post"], url_path="propose-codes")
    def propose_codes_action(self, request, patient_id=None, pk=None):
        encounter = self.get_object()
        ser = ProposeCodesSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        if ser.validated_data.get("replace"):
            encounter.proposed_codes.all().delete()
        propose_codes(
            encounter,
            ser.validated_data["codes"],
            facts=ser.validated_data.get("facts"),
            request=request,
        )
        encounter.refresh_from_db()
        return Response(EncounterSerializer(encounter, context=self.get_serializer_context()).data)

    @extend_schema(
        tags=["encounter"],
        summary="Clinician attest proposed codes",
        request=AttestCodesSerializer,
        responses={200: EncounterSerializer},
    )
    @action(detail=True, methods=["post"], url_path="attest")
    def attest_action(self, request, patient_id=None, pk=None):
        encounter = self.get_object()
        ser = AttestCodesSerializer(data=request.data)
        ser.is_valid(raise_exception=True)
        try:
            attest_codes(encounter, ser.validated_data["items"], request=request)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        encounter.refresh_from_db()
        return Response(EncounterSerializer(encounter, context=self.get_serializer_context()).data)

    @extend_schema(
        tags=["encounter"],
        summary="Generate claim from attested encounter",
        request=None,
        responses={201: ClaimSerializer},
    )
    @action(detail=True, methods=["post"], url_path="generate-claim")
    def generate_claim_action(self, request, patient_id=None, pk=None):
        encounter = self.get_object()
        try:
            claim = generate_claim_from_encounter(encounter, request=request)
        except ValueError as exc:
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response(ClaimSerializer(claim).data, status=status.HTTP_201_CREATED)


@extend_schema_view(
    list=extend_schema(tags=["encounter"], summary="List clinical facts"),
    retrieve=extend_schema(tags=["encounter"], summary="Get clinical fact"),
    create=extend_schema(tags=["encounter"], summary="Create clinical fact"),
    partial_update=extend_schema(tags=["encounter"], summary="Update clinical fact"),
)
class ClinicalFactViewSet(NestedViewMixin, viewsets.ModelViewSet):
    queryset = ClinicalFact.objects.select_related("encounter")
    serializer_class = ClinicalFactSerializer
    http_method_names = ["get", "post", "patch", "head", "options"]
    parent_lookups = {"encounter_id": "encounter_id"}

    def perform_create(self, serializer):
        encounter = require_parent(
            Encounter,
            self.kwargs["encounter_id"],
            patient_id=self.kwargs["patient_id"],
        )
        serializer.save(encounter=encounter)


@extend_schema_view(
    list=extend_schema(tags=["encounter"], summary="List proposed codes"),
    retrieve=extend_schema(tags=["encounter"], summary="Get proposed code"),
    create=extend_schema(tags=["encounter"], summary="Create proposed code"),
    partial_update=extend_schema(tags=["encounter"], summary="Update proposed code"),
)
class ProposedCodeViewSet(NestedViewMixin, viewsets.ModelViewSet):
    queryset = ProposedCode.objects.select_related("encounter")
    serializer_class = ProposedCodeSerializer
    http_method_names = ["get", "post", "patch", "head", "options"]
    parent_lookups = {"encounter_id": "encounter_id"}

    def perform_create(self, serializer):
        encounter = require_parent(
            Encounter,
            self.kwargs["encounter_id"],
            patient_id=self.kwargs["patient_id"],
        )
        serializer.save(encounter=encounter)


@extend_schema_view(
    list=extend_schema(tags=["encounter"], summary="List attested codes"),
    retrieve=extend_schema(tags=["encounter"], summary="Get attested code"),
    create=extend_schema(tags=["encounter"], summary="Create attested code"),
    partial_update=extend_schema(tags=["encounter"], summary="Update attested code"),
)
class AttestedCodeViewSet(NestedViewMixin, viewsets.ModelViewSet):
    queryset = AttestedCode.objects.select_related("encounter", "clinician")
    serializer_class = AttestedCodeSerializer
    http_method_names = ["get", "post", "patch", "head", "options"]
    parent_lookups = {"encounter_id": "encounter_id"}

    def perform_create(self, serializer):
        encounter = require_parent(
            Encounter,
            self.kwargs["encounter_id"],
            patient_id=self.kwargs["patient_id"],
        )
        clinician = get_current_user(self.request)
        if clinician is None:
            raise serializers.ValidationError(
                {"detail": "Authenticated clinician required."}
            )
        serializer.save(encounter=encounter, clinician=clinician)
