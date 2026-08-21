"""Minimal CoverageEligibilityRequest/Response HTTP surface for Slice E (WP-34)."""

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
from apps.canonical.eligibility_clinical import (
    create_eligibility_request,
    create_eligibility_response,
)
from apps.canonical.errors import CanonicalValidationError
from apps.canonical.mappers.eligibility import (
    eligibility_request_to_api,
    eligibility_response_to_api,
)
from apps.claims.models import Coverage, Patient
from apps.encounters.models import Visit


class CoverageEligibilityRequestCreateView(APIView):
    """
    POST /coverage-eligibility-requests/

    Canonical store for the *request* shape. Product run path is still
    POST /v1/visits/{visitId}/eligibility (Group F) — this is Group D plumbing.
    """

    def post(self, request: Request) -> Response:
        corr = _correlation_id(request)
        body = request.data if isinstance(request.data, dict) else {}
        try:
            tenant_id = _tenant_id(request, body)
            visit_id = str(body.get("visitId") or "")
            visit = Visit.objects.filter(tenant_id=tenant_id, id=visit_id).first()
            if visit is None:
                return Response(
                    {"error": {"code": "NOT_FOUND", "message": "Visit not found"}},
                    status=404,
                )

            patient_id = body.get("patientId") or str(visit.patient_id)
            patient = _resolve_by_prefix(Patient, tenant_id, str(patient_id), "PAT")
            if patient is None or not patient.fhir_patient_id:
                return Response(
                    {"error": {"code": "NOT_FOUND", "message": "Patient not found"}},
                    status=404,
                )

            coverage_fhir = str(body.get("coverageId") or "").replace("Coverage/", "")
            if not coverage_fhir and body.get("coverageRowId"):
                cov = Coverage.objects.filter(
                    tenant_id=tenant_id, id=body.get("coverageRowId")
                ).first()
                if cov and cov.fhir_coverage_id:
                    coverage_fhir = cov.fhir_coverage_id.replace("Coverage/", "")
            if not coverage_fhir:
                return Response(
                    {
                        "error": {
                            "code": "VALIDATION",
                            "message": "coverageId required",
                        }
                    },
                    status=422,
                )

            stored = create_eligibility_request(
                tenant_id=tenant_id,
                actor=_actor(request),
                patient_fhir_id=patient.fhir_patient_id.replace("Patient/", ""),
                coverage_fhir_id=coverage_fhir,
                visit_id=str(visit.id),
                department=str(body.get("department") or ""),
                service_date=body.get("serviceDate") or body.get("servicedDate"),
                items=body.get("items") or [],
                facility_id=body.get("facilityId"),
            )
            return _phi_headers(
                Response(
                    eligibility_request_to_api(stored),
                    status=status.HTTP_201_CREATED,
                )
            )
        except CanonicalValidationError as exc:
            return _error_response(exc, corr)


class CoverageEligibilityResponseCreateView(APIView):
    """
    POST /coverage-eligibility-responses/

    Stores the four checks + benefits onto eligibility_* tables.
    Does NOT call the Eligibility Agent — that is Group F.
    """

    def post(self, request: Request) -> Response:
        corr = _correlation_id(request)
        body = request.data if isinstance(request.data, dict) else {}
        try:
            tenant_id = _tenant_id(request, body)
            stored = create_eligibility_response(
                tenant_id=tenant_id,
                actor=_actor(request),
                request_fhir_id=str(body.get("requestId") or "").replace(
                    "CoverageEligibilityRequest/", ""
                )
                or None,
                visit_id=str(body.get("visitId") or ""),
                department=str(body.get("department") or ""),
                outcome=str(body.get("outcome") or "Pending"),
                patient_fhir_id=str(body.get("patientId") or "")
                .replace("Patient/", "")
                or None,
                coverage_fhir_id=str(body.get("coverageId") or "")
                .replace("Coverage/", "")
                or None,
                network_status=str(body.get("network") or body.get("networkStatus") or "Unknown"),
                auth_required=body.get("authRequired"),
                referral_required=body.get("referralRequired"),
                effective_from=(body.get("coverageInForce") or {}).get("start")
                if isinstance(body.get("coverageInForce"), dict)
                else body.get("effectiveFrom"),
                effective_to=(body.get("coverageInForce") or {}).get("end")
                if isinstance(body.get("coverageInForce"), dict)
                else body.get("effectiveTo"),
                deductible_aed=body.get("deductibleAed"),
                deductible_remaining_aed=body.get("deductibleRemainingAed"),
                checks=body.get("checks") or body.get("items") or [],
                benefits=body.get("benefits") or [],
                verification_method=str(body.get("source") or body.get("verificationMethod") or "rules"),
                case_id=body.get("caseId"),
                rule_ids=body.get("ruleIds") or [],
            )
            return _phi_headers(
                Response(
                    eligibility_response_to_api(stored),
                    status=status.HTTP_201_CREATED,
                )
            )
        except CanonicalValidationError as exc:
            return _error_response(exc, corr)
