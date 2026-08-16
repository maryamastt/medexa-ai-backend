"""
Pre-Auth Work Queue ΓÇö thin list for FE Work Queue (WP-125 / API ┬º5.6 companion).

Returns:
  - Orders with an AuthorizationRequest in the requested review statuses, and
  - (optional) Blocked orders that still need Assess so encounter handoffs surface.
"""

from __future__ import annotations

from uuid import UUID

from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.common.enums import OrderReleaseState, ReviewStatus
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


def _serialize_order(order: ServiceOrder) -> dict:
    auth = order.auth_request
    patient = getattr(order.visit, "patient", None) if order.visit_id else None
    patient_label = None
    # Demo catalog embeds a display name in description (no PHI decrypt in list APIs).
    desc = (order.description or "").strip()
    if desc.startswith("[DEMO ") and "] " in desc:
        after = desc.split("] ", 1)[1]
        patient_label = after.split(" — ", 1)[0].strip() if " — " in after else after
    if not patient_label and patient is not None:
        patient_label = (
            getattr(patient, "mrn", None)
            or getattr(patient, "fhir_patient_id", None)
            or f"Patient/{patient.id}"
        )
    payer_code = None
    coverage = getattr(order.visit, "coverage", None) if order.visit_id else None
    if coverage is not None and getattr(coverage, "payer", None):
        payer_code = coverage.payer.payer_code

    return {
        "orderId": str(order.id),
        "authorizationRequestId": str(auth.id) if auth else None,
        "patientLabel": patient_label,
        "serviceCode": str(order.code_id),
        "serviceLabel": order.description or str(order.code_id),
        "payerCode": payer_code,
        "requirement": (auth.requirement if auth else None) or order.auth_requirement,
        "recommendation": _recommendation_from_auth(auth) if auth else None,
        "reviewStatus": auth.review_status if auth else "NeedsAssess",
        "submissionStatus": auth.submission_status if auth else "NotSubmitted",
        "payerDecision": auth.payer_decision if auth else "Pending",
        "releaseState": order.release_state,
        "approvalLikelihood": auth.approval_likelihood if auth else None,
        "missingDocuments": list(auth.missing_documents or []) if auth else [],
        "updatedAt": (
            (auth.updated_at.isoformat() if auth and auth.updated_at else None)
            or (order.ordered_at.isoformat() if order.ordered_at else None)
        ),
        "slaStartedAt": (
            auth.created_at.isoformat()
            if auth and auth.created_at
            else (order.ordered_at.isoformat() if order.ordered_at else None)
        ),
        "needsAssess": auth is None,
    }


class PreauthQueueView(APIView):
    """
    GET /api/preauth/queue/
    Query:
      reviewStatus=Pending,Escalated (default)
      includeNeedsAssess=1 (default) ΓÇö also list Blocked orders with no auth_request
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

        include_needs = str(
            request.query_params.get("includeNeedsAssess") or "1"
        ).lower() in {"1", "true", "yes"}

        related = (
            "auth_request",
            "code",
            "visit",
            "visit__patient",
            "visit__coverage",
            "visit__coverage__payer",
        )

        assessed = (
            ServiceOrder.objects.filter(
                tenant_id=tenant_id,
                auth_request__isnull=False,
                auth_request__review_status__in=wanted,
            )
            .select_related(*related)
            .order_by("auth_request__updated_at")
        )

        items = [_serialize_order(order) for order in assessed[:100]]
        seen = {row["orderId"] for row in items}

        if include_needs and len(items) < 100:
            pending_assess = (
                ServiceOrder.objects.filter(
                    tenant_id=tenant_id,
                    auth_request__isnull=True,
                    release_state=OrderReleaseState.BLOCKED,
                )
                .select_related(*related)
                .order_by("-ordered_at")
            )
            for order in pending_assess:
                oid = str(order.id)
                if oid in seen:
                    continue
                items.append(_serialize_order(order))
                seen.add(oid)
                if len(items) >= 100:
                    break

        return Response({"items": items, "count": len(items)})
