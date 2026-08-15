"""Thin AuditEvent / Provenance HTTP surface for Slice G (WP-39 / WP-40)."""

from __future__ import annotations

from uuid import UUID

from rest_framework import status
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.canonical.api.views import (
    _actor,
    _correlation_id,
    _error_response,
    _phi_headers,
    _tenant_id,
)
from apps.canonical.audit_clinical import project_audit_event, project_provenance
from apps.canonical.errors import CanonicalValidationError


class AuditEventCreateView(APIView):
    """POST /audit-events/ — usually system-emitted; exposed for tests/ops."""

    def post(self, request: Request) -> Response:
        corr = _correlation_id(request)
        body = request.data if isinstance(request.data, dict) else {}
        try:
            tenant_id = _tenant_id(request, body)
            out = project_audit_event(
                tenant_id=tenant_id,
                actor=_actor(request),
                action=str(body.get("action") or "Canonical Put"),
                entity_type=str(body.get("entityType") or "Resource"),
                entity_fhir_id=str(body.get("entityId") or "").split("/")[-1],
                detail=body.get("detail"),
                outcome=str(body.get("outcome") or "0"),
                correlation_id=corr,
            )
            return _phi_headers(Response(out, status=status.HTTP_201_CREATED))
        except CanonicalValidationError as exc:
            return _error_response(exc, corr)


class ProvenanceCreateView(APIView):
    """POST /provenances/ — WP-40; model alone cannot decide clinical outcomes."""

    def post(self, request: Request) -> Response:
        corr = _correlation_id(request)
        body = request.data if isinstance(request.data, dict) else {}
        try:
            tenant_id = _tenant_id(request, body)
            mid = body.get("modelInvocationId")
            model_invocation_id = UUID(str(mid)) if mid else None
            out = project_provenance(
                tenant_id=tenant_id,
                actor=_actor(request),
                target_type=str(body.get("targetType") or ""),
                target_fhir_id=str(body.get("targetId") or "").split("/")[-1],
                source=str(body.get("source") or "api.provenances.create"),
                deciding_agent=str(body.get("decidingAgent") or "human"),
                rule_ids=body.get("ruleIds") or [],
                model_invocation_id=model_invocation_id,
            )
            return _phi_headers(Response(out, status=status.HTTP_201_CREATED))
        except CanonicalValidationError as exc:
            return _error_response(exc, corr)
        except (ValueError, TypeError) as exc:
            return Response(
                {"error": {"code": "VALIDATION", "message": str(exc)}},
                status=422,
            )
