from drf_spectacular.utils import OpenApiParameter, OpenApiResponse, extend_schema
from rest_framework import status
from rest_framework.decorators import api_view
from rest_framework.response import Response
from rest_framework.views import APIView

from .adapters.mock_payer import MOCK_SCENARIOS
from .models import AuditEvent
from .schema_examples import ELIGIBILITY_EXAMPLES
from .serializers import (
    AuditEventSerializer,
    EligibilityRequestSerializer,
    EligibilityResponseSerializer,
    HealthSerializer,
    MockScenarioListSerializer,
    ValidationErrorSerializer,
)
from .services import run_eligibility_check


@extend_schema(
    summary="Health check",
    description="Confirms that the Medexa backend process is running.",
    responses={200: HealthSerializer},
    tags=["System"],
)
@api_view(["GET"])
def health(request):
    return Response(
        {
            "status": "ok",
            "service": "medexa-ai-backend",
            "mode": "mock",
        }
    )


@extend_schema(
    summary="List Eligibility Agent mock scenarios",
    description=(
        "Lists deterministic synthetic payer outcomes accepted by the eligibility "
        "check endpoint. No patient records or credentials are returned."
    ),
    responses={200: MockScenarioListSerializer},
    tags=["Eligibility"],
)
@api_view(["GET"])
def mock_scenarios(request):
    return Response(
        {
            "scenarios": [
                {"name": name, "description": description}
                for name, description in MOCK_SCENARIOS.items()
            ]
        }
    )


class EligibilityCheckCreateView(APIView):
    @extend_schema(
        summary="Run the Eligibility Agent",
        description=(
            "Calls the configured payer adapter and evaluates insurance membership, "
            "active coverage on the date of service, procedure coverage, and exact "
            "demographic/policy matching. Review outcomes never progress to "
            "Pre-Authorization. Timeout and payer-failure responses preserve the "
            "normalized body and include exponential-backoff metadata."
        ),
        request=EligibilityRequestSerializer,
        responses={
            200: EligibilityResponseSerializer,
            400: OpenApiResponse(
                response=ValidationErrorSerializer,
                description="Nested request validation failed.",
            ),
            503: OpenApiResponse(
                response=EligibilityResponseSerializer,
                description="The payer service failed; retry is scheduled.",
            ),
            504: OpenApiResponse(
                response=EligibilityResponseSerializer,
                description="The payer service timed out; retry is scheduled.",
            ),
        },
        examples=ELIGIBILITY_EXAMPLES,
        tags=["Eligibility"],
    )
    def post(self, request):
        serializer = EligibilityRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        result = run_eligibility_check(serializer.validated_data)

        failure_codes = {
            reason["code"] for reason in result.get("failure_reasons", [])
        }
        if "PAYER_TIMEOUT" in failure_codes:
            response_status = status.HTTP_504_GATEWAY_TIMEOUT
        elif "PAYER_UNAVAILABLE" in failure_codes:
            response_status = status.HTTP_503_SERVICE_UNAVAILABLE
        else:
            response_status = status.HTTP_200_OK
        return Response(result, status=response_status)


class AuditEventListView(APIView):
    @extend_schema(
        summary="Look up Eligibility Agent audit events",
        description=(
            "Returns PHI-minimized audit records. Optionally filter by external "
            "claim ID."
        ),
        parameters=[
            OpenApiParameter(
                name="claim_id",
                type=str,
                location=OpenApiParameter.QUERY,
                required=False,
                description="External claim reference, for example CLM-1001.",
            )
        ],
        responses={200: AuditEventSerializer(many=True)},
        tags=["Eligibility"],
    )
    def get(self, request):
        queryset = AuditEvent.objects.all()
        claim_id = request.query_params.get("claim_id")
        if claim_id:
            queryset = queryset.filter(claim_id=claim_id)
        return Response(AuditEventSerializer(queryset, many=True).data)
