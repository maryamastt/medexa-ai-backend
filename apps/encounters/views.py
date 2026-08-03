from drf_spectacular.utils import OpenApiExample, extend_schema, extend_schema_view
from rest_framework import viewsets

from apps.encounters.models import Encounter
from apps.encounters.serializers import EncounterSerializer


@extend_schema_view(
    create=extend_schema(
        summary="Start / save encounter",
        description=(
            "Creates encounter for ijaza-fe ambient session. "
            "Stores transcript, visit started_at/ended_at, and ICD10/CPT as proposed_codes. "
            "Does not generate a claim."
        ),
        examples=[
            OpenApiExample(
                "Ijaza encounter",
                value={
                    "patient": 1,
                    "facility": 1,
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
    list=extend_schema(summary="List encounters"),
    retrieve=extend_schema(summary="Get encounter with proposed codes"),
    partial_update=extend_schema(
        summary="Update encounter transcript/codes",
        description="PATCH mid-session updates (transcript and/or codes).",
    ),
)
class EncounterViewSet(viewsets.ModelViewSet):
    queryset = Encounter.objects.select_related(
        "patient", "clinician", "facility", "organization"
    ).prefetch_related("proposed_codes", "patient__coverages__payer")
    serializer_class = EncounterSerializer
    http_method_names = ["get", "post", "put", "patch", "head", "options"]
    filterset_fields = ("organization", "facility", "patient", "status")
