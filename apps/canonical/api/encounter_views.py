"""API Spec §5.3 Encounter endpoints."""

from __future__ import annotations

import uuid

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
from apps.canonical.errors import CanonicalValidationError
from apps.canonical.encounter_clinical import create_encounter
from apps.canonical.mappers.encounter import encounter_to_api
from apps.claims.models import Patient
from apps.encounters.models import Encounter


class EncounterListCreateView(APIView):
    def get(self, request: Request) -> Response:
        try:
            tenant_id = _tenant_id(request, dict(request.query_params))
        except (CanonicalValidationError, ValueError):
            return Response(
                {"error": {"code": "VALIDATION_FAILED", "message": "invalid tenant"}},
                status=400,
            )
        rows = (
            Encounter.objects.filter(tenant_id=tenant_id)
            .select_related("patient")
            .order_by("-start_at")[:50]
        )
        data = [encounter_to_api(r, tenant_id=str(tenant_id)) for r in rows]
        return _phi_headers(
            Response({"data": data, "nextCursor": None, "hasMore": False})
        )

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
            clinician = body.get("clinician") or {}
            period = body.get("period") or {}
            stored = create_encounter(
                tenant_id=tenant_id,
                patient_fhir_id=patient.fhir_patient_id.replace("Patient/", ""),
                facility_id=str(body.get("facilityId") or ""),
                clinician_licence=str(
                    clinician.get("dhaLicenceId") or clinician.get("id") or ""
                ),
                start_at=str(period.get("start") or ""),
                actor=_actor(request),
                encounter_class=str(body.get("class") or "OUTPATIENT"),
                end_at=period.get("end"),
                case_id=body.get("caseId"),
                presenting_complaint=body.get("presentingComplaint"),
                diagnoses=body.get("diagnoses") or [],
                service_lines=body.get("serviceLines") or [],
            )
            row = Encounter.objects.get(pk=stored["_row_id"])
            payload = encounter_to_api(row, tenant_id=str(tenant_id))
            resp = Response(payload, status=status.HTTP_201_CREATED)
            resp["Location"] = f"/v1/encounters/{payload['id']}"
            return _phi_headers(resp)
        except CanonicalValidationError as exc:
            return _error_response(exc, corr)


class EncounterDetailView(APIView):
    def get(self, request: Request, encounter_id: str) -> Response:
        try:
            tenant_id = _tenant_id(request, dict(request.query_params))
        except (CanonicalValidationError, ValueError):
            return Response(
                {"error": {"code": "VALIDATION_FAILED", "message": "invalid tenant"}},
                status=400,
            )
        row = _resolve_by_prefix(Encounter, tenant_id, encounter_id, "ENC")
        if row is None:
            return Response(
                {"error": {"code": "NOT_FOUND", "message": "Encounter not found"}},
                status=404,
            )
        return _phi_headers(
            Response(encounter_to_api(row, tenant_id=str(tenant_id)))
        )