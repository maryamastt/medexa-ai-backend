"""Minimal Claim / ClaimResponse HTTP surface for Slice D."""

from __future__ import annotations

from rest_framework import status
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.canonical.api.views import (
    _actor,
    _correlation_id,
    _error_response,
    _phi_headers,
    _resolve_by_prefix,
    _tenant_id,
)
from apps.canonical.claim_clinical import create_claim, create_claim_response
from apps.canonical.errors import CanonicalValidationError
from apps.canonical.mappers.claim import claim_response_to_api, claim_to_api
from apps.claims.models import Patient


class ClaimCreateView(APIView):
    """POST /claims/ — body includes use=preauthorization|claim."""

    def post(self, request: Request) -> Response:
        corr = _correlation_id(request)
        body = request.data if isinstance(request.data, dict) else {}
        try:
            tenant_id = _tenant_id(request, body)
            patient_id = body.get("patientId")
            patient = _resolve_by_prefix(Patient, tenant_id, str(patient_id), "PAT")
            if patient is None or not patient.fhir_patient_id:
                return Response(
                    {"error": {"code": "NOT_FOUND", "message": "Patient not found"}},
                    status=404,
                )
            stored = create_claim(
                tenant_id=tenant_id,
                actor=_actor(request),
                use=str(body.get("use") or "claim"),
                patient_fhir_id=patient.fhir_patient_id.replace("Patient/", ""),
                encounter_fhir_id=(body.get("encounterId") or "").replace("Encounter/", "")
                or None,
                facility_id=str(body.get("facilityId") or ""),
                diagnoses=body.get("diagnoses") or body.get("diagnosis") or [],
                items=body.get("items") or body.get("serviceLines") or [],
                insurer_payer_code=(body.get("payer") or {}).get("code")
                if isinstance(body.get("payer"), dict)
                else body.get("payerCode"),
                gross=str((body.get("gross") or {}).get("amount") or body.get("gross") or "0.00"),
                patient_share=str(
                    (body.get("patientShare") or {}).get("amount")
                    or body.get("patientShare")
                    or "0.00"
                ),
                net=str((body.get("net") or {}).get("amount") or body.get("net") or "0.00"),
                case_id=body.get("caseId"),
                authorization_request_id=body.get("authorizationRequestId"),
            )
            return _phi_headers(
                Response(claim_to_api(stored), status=status.HTTP_201_CREATED)
            )
        except CanonicalValidationError as exc:
            return _error_response(exc, corr)


class ClaimResponseCreateView(APIView):
    """POST /claim-responses/ — stores decision on AuthorizationRequest."""

    def post(self, request: Request) -> Response:
        corr = _correlation_id(request)
        body = request.data if isinstance(request.data, dict) else {}
        try:
            tenant_id = _tenant_id(request, body)
            stored = create_claim_response(
                tenant_id=tenant_id,
                actor=_actor(request),
                claim_fhir_id=str(body.get("claimId") or "").replace("Claim/", ""),
                outcome=str(body.get("outcome") or body.get("decision") or "Pending"),
                use=str(body.get("use") or "preauthorization"),
                disposition=body.get("disposition"),
                denial_code=body.get("denialCode"),
                authorization_request_id=body.get("authorizationRequestId"),
                rule_ids=body.get("ruleIds") or [],
            )
            return _phi_headers(
                Response(claim_response_to_api(stored), status=status.HTTP_201_CREATED)
            )
        except CanonicalValidationError as exc:
            return _error_response(exc, corr)