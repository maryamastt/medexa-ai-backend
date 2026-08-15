"""
Pre-Auth Work Queue — thin list for FE Work Queue (WP-125 / API §5.6 companion).

Returns current AuthorizationRequest per ServiceOrder (via auth_request pointer).
"""

from __future__ import annotations

from uuid import UUID

from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.common.enums import ReviewStatus
from apps.encounters.models import ServiceOrder


def _tenant_id(request: Request) -> UUID:
    raw = (
        request.headers.get("X-Tenant-Id")
        or request.query_params.get("tenantId")
        or getattr(getattr(request, "user", None), "tenant_id", None)
    )
    if not raw:
        raise ValueError("tenantId required")
    return UUID(str(raw))


def _recommendation_from_auth(auth) -> str | None:
    for item in auth.top_factors or []:
        if isinstance(item, dict) and item.get("_recommendation"):
            return str(item["_recommendation"])
    return None


class PreauthQueueView(APIView):
    """
    GET /api/preauth/queue/
    Query: reviewStatus=Pending,Escalated (comma-separated; default Pending+Escalated)
    """

    def get(self, request: Request) -> Response:
        try:
            tenant_id = _tenant_id(request)
        except ValueError as exc:
            return Response(
                {"error": {"code": "VALIDATION", "message": str(exc)}},
                status=422,
            )

        raw = request.query_params.get("reviewStatus") or "Pending,Escalated"
        wanted = {s.strip() for s in raw.split(",") if s.strip()}
        if not wanted:
            wanted = {ReviewStatus.PENDING, ReviewStatus.ESCALATED}

        qs = (
            ServiceOrder.objects.filter(
                tenant_id=tenant_id,
                auth_request__isnull=False,
                auth_request__review_status__in=wanted,
            )
            .select_related(
                "auth_request",
                "code",
                "visit",
                "visit__patient",
                "visit__coverage",
                "visit__coverage__payer",
            )
            .order_by("auth_request__updated_at")
        )

        items = []
        for order in qs[:100]:
            auth = order.auth_request
            if auth is None:
                continue
            patient = getattr(order.visit, "patient", None) if order.visit_id else None
            patient_label = None
            if patient is not None:
                # PHI name is envelope-encrypted — never decrypt in list APIs.
                patient_label = (
                    getattr(patient, "mrn", None)
                    or getattr(patient, "fhir_patient_id", None)
                    or f"Patient/{patient.id}"
                )
            payer_code = None
            coverage = getattr(order.visit, "coverage", None) if order.visit_id else None
            if coverage is not None and getattr(coverage, "payer", None):
                payer_code = coverage.payer.payer_code

            items.append(
                {
                    "orderId": str(order.id),
                    "authorizationRequestId": str(auth.id),
                    "patientLabel": patient_label,
                    "serviceCode": str(order.code_id),
                    "serviceLabel": order.description or str(order.code_id),
                    "payerCode": payer_code,
                    "requirement": auth.requirement or order.auth_requirement,
                    "recommendation": _recommendation_from_auth(auth),
                    "reviewStatus": auth.review_status,
                    "submissionStatus": auth.submission_status,
                    "payerDecision": auth.payer_decision,
                    "releaseState": order.release_state,
                    "approvalLikelihood": auth.approval_likelihood,
                    "missingDocuments": list(auth.missing_documents or []),
                    "updatedAt": auth.updated_at.isoformat() if auth.updated_at else None,
                    "slaStartedAt": auth.created_at.isoformat() if auth.created_at else None,
                }
            )

        return Response({"items": items, "count": len(items)})
