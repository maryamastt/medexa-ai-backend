"""Minimal EOB / PaymentReconciliation HTTP surface for Slice F."""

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
from apps.canonical.eob_clinical import create_eob, create_payment_reconciliation
from apps.canonical.errors import CanonicalValidationError
from apps.canonical.mappers.eob import eob_to_api, payment_reconciliation_to_api
from apps.claims.models import Patient


class ExplanationOfBenefitCreateView(APIView):
    """POST /explanation-of-benefits/"""

    def post(self, request: Request) -> Response:
        corr = _correlation_id(request)
        body = request.data if isinstance(request.data, dict) else {}
        try:
            tenant_id = _tenant_id(request, body)
            patient = _resolve_by_prefix(
                Patient, tenant_id, str(body.get("patientId") or ""), "PAT"
            )
            if patient is None or not patient.fhir_patient_id:
                return Response(
                    {"error": {"code": "NOT_FOUND", "message": "Patient not found"}},
                    status=404,
                )
            stored = create_eob(
                tenant_id=tenant_id,
                actor=_actor(request),
                patient_fhir_id=patient.fhir_patient_id.replace("Patient/", ""),
                claim_fhir_id=str(body.get("claimId") or "").replace("Claim/", "") or None,
                insurer_payer_code=(body.get("payer") or {}).get("code")
                if isinstance(body.get("payer"), dict)
                else body.get("payerCode"),
                outcome=str(body.get("outcome") or "complete"),
                lines=body.get("lines") or body.get("items") or [],
                billed_total=str(
                    (body.get("billed") or {}).get("amount")
                    or body.get("billedTotal")
                    or "0.00"
                ),
                allowed_total=str(
                    (body.get("allowed") or {}).get("amount")
                    or body.get("allowedTotal")
                    or "0.00"
                ),
                paid_total=str(
                    (body.get("paid") or {}).get("amount")
                    or body.get("paidTotal")
                    or "0.00"
                ),
                patient_share_total=str(
                    (body.get("patientShare") or {}).get("amount")
                    or body.get("patientShareTotal")
                    or "0.00"
                ),
                remittance_id=body.get("remittanceId"),
                case_id=body.get("caseId"),
            )
            return _phi_headers(
                Response(eob_to_api(stored), status=status.HTTP_201_CREATED)
            )
        except CanonicalValidationError as exc:
            return _error_response(exc, corr)


class PaymentReconciliationCreateView(APIView):
    """POST /payment-reconciliations/"""

    def post(self, request: Request) -> Response:
        corr = _correlation_id(request)
        body = request.data if isinstance(request.data, dict) else {}
        try:
            tenant_id = _tenant_id(request, body)
            stored = create_payment_reconciliation(
                tenant_id=tenant_id,
                actor=_actor(request),
                payment_amount=str(
                    (body.get("paymentAmount") or {}).get("amount")
                    or body.get("paymentAmount")
                    or "0.00"
                ),
                payment_date=body.get("paymentDate"),
                payment_identifier=body.get("paymentIdentifier"),
                payer_code=body.get("payerCode"),
                detail=body.get("detail") or body.get("details") or [],
                remittance_id=body.get("remittanceId"),
                rule_ids=body.get("ruleIds") or [],
            )
            return _phi_headers(
                Response(
                    payment_reconciliation_to_api(stored),
                    status=status.HTTP_201_CREATED,
                )
            )
        except CanonicalValidationError as exc:
            return _error_response(exc, corr)