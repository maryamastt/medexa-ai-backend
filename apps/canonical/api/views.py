"""HTTP adapters for WP-32 / WP-33 — API Spec JSON in and out."""

from __future__ import annotations

import uuid
from datetime import date

from django.db import IntegrityError
from rest_framework import status
from rest_framework.exceptions import NotAuthenticated, PermissionDenied
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.permissions import (
    AuthenticationContextError,
    CanAccessVisits,
    authenticated_context,
)
from apps.audit.services import log_event
from apps.canonical.errors import CanonicalValidationError, Issue
from apps.canonical.identifiers import DefaultIdentifierService, normalize_emirates_id
from apps.canonical.mappers.coverage import coverage_to_api
from apps.canonical.mappers.patient import patient_to_api
from apps.canonical.patient_coverage import create_coverage, create_patient
from apps.claims.models import Coverage, Patient
from apps.common.encryption import hash_value


def _correlation_id(request: Request) -> str:
    return request.headers.get("X-Correlation-Id") or str(uuid.uuid4())


def _tenant_id(request: Request, body: dict | None = None) -> uuid.UUID:
    body = body or {}
    raw = body.get("tenant") or body.get("tenantId")
    user = getattr(request, "user", None)
    tid = getattr(user, "tenant_id", None) if user is not None else None
    if tid:
        authenticated_tenant = uuid.UUID(str(tid))
        if raw and uuid.UUID(str(raw)) != authenticated_tenant:
            raise PermissionDenied("The requested tenant does not match the authenticated tenant.")
        return authenticated_tenant
    if raw:
        # Retained for local AUTH_REQUIRED=False fixtures. Production requests are
        # permission-gated and always derive tenant ownership from the JWT user.
        return uuid.UUID(str(raw))
    raise CanonicalValidationError(
        issues=[],
        message="tenant is required",
    )


def _authenticated_tenant_id(
    request: Request, body: dict | None = None
) -> uuid.UUID:
    """Derive tenant ownership from the authenticated user, never browser input."""
    try:
        user = authenticated_context(request)
    except AuthenticationContextError as exc:
        if exc.http_status == status.HTTP_401_UNAUTHORIZED:
            raise NotAuthenticated(exc.message) from exc
        raise PermissionDenied(exc.message) from exc
    tid = user.tenant_id
    authenticated_tenant = uuid.UUID(str(tid))
    body = body or {}
    raw = body.get("tenant") or body.get("tenantId")
    if raw:
        raise PermissionDenied(
            "tenant and tenantId must not be supplied; tenant is derived from authentication."
        )
    return authenticated_tenant


def _actor(request: Request) -> str:
    user = getattr(request, "user", None)
    if user is not None and getattr(user, "is_authenticated", False):
        return (
            getattr(user, "email", None)
            or getattr(user, "username", None)
            or str(getattr(user, "id", "user"))
        )
    return "system"


def _error_response(exc: CanonicalValidationError, correlation_id: str) -> Response:
    return Response(exc.to_api_error(correlation_id), status=exc.http_status())


def _phi_headers(response: Response) -> Response:
    response["Cache-Control"] = "no-store"
    return response


def _resolve_by_prefix(model, tenant_id: uuid.UUID, prefixed: str, prefix: str):
    raw = prefixed.strip()
    if raw.upper().startswith(prefix.upper()):
        token = raw.split("-", 1)[-1].replace("-", "").lower()
        for row in model.objects.filter(tenant_id=tenant_id).only("id").iterator():
            if str(row.id).replace("-", "").lower().startswith(token[:8]):
                return model.objects.get(pk=row.id)
        return None
    try:
        return model.objects.get(tenant_id=tenant_id, pk=uuid.UUID(raw))
    except (ValueError, model.DoesNotExist):
        return None


class PatientListCreateView(APIView):
    """GET /patients · POST /patients — API Spec §5.2."""

    permission_classes = [CanAccessVisits]

    def get(self, request: Request) -> Response:
        corr = _correlation_id(request)
        try:
            tenant_id = _authenticated_tenant_id(
                request, dict(request.query_params)
            )
        except (CanonicalValidationError, ValueError) as exc:
            if isinstance(exc, CanonicalValidationError):
                return _error_response(exc, corr)
            return Response(
                {"error": {"code": "VALIDATION_FAILED", "message": "invalid tenant"}},
                status=400,
            )
        rows = Patient.objects.filter(tenant_id=tenant_id).order_by("-created_at")[:50]
        data = [
            patient_to_api(row, tenant_id=str(tenant_id), include_value=False)
            for row in rows
        ]
        return _phi_headers(
            Response({"data": data, "nextCursor": None, "hasMore": False})
        )

    def post(self, request: Request) -> Response:
        corr = _correlation_id(request)
        body = request.data if isinstance(request.data, dict) else {}
        try:
            tenant_id = _authenticated_tenant_id(request, body)
            emirates_id = body.get("emiratesId") or body.get("emirates_id")
            # API Spec may send identifiers[].value
            if not emirates_id:
                for ident in body.get("identifiers") or []:
                    if isinstance(ident, dict) and ident.get("type") == "EMIRATES_ID":
                        emirates_id = ident.get("value")
            name = body.get("name")
            if isinstance(name, dict):
                full_name = name.get("text") or ""
            else:
                full_name = body.get("fullName") or body.get("full_name") or ""
            if not emirates_id or not full_name:
                raise CanonicalValidationError(
                    message="emiratesId and name.text are required",
                )
            normalized_emirates_id = normalize_emirates_id(str(emirates_id))
            DefaultIdentifierService().tokenize(
                tenant_id=str(tenant_id),
                id_type="EMIRATES_ID",
                value=normalized_emirates_id,
            )
            existing = Patient.objects.filter(
                tenant_id=tenant_id,
                emirates_id_hash=hash_value(normalized_emirates_id),
            ).first()
            if existing is not None:
                return _phi_headers(
                    Response(
                        {
                            "error": {
                                "code": "PATIENT_ALREADY_EXISTS",
                                "message": "A patient with this Emirates ID already exists.",
                                "correlationId": corr,
                            },
                            "existingPatient": patient_to_api(
                                existing, tenant_id=str(tenant_id)
                            ),
                        },
                        status=status.HTTP_409_CONFLICT,
                    )
                )
            gender = body.get("gender")
            birth_date = body.get("birthDate") or body.get("date_of_birth")
            if birth_date:
                try:
                    parsed_birth_date = date.fromisoformat(str(birth_date))
                except ValueError as exc:
                    raise CanonicalValidationError(
                        issues=[Issue(path="birthDate", issue="format")],
                        message="birthDate must be a valid ISO date.",
                    ) from exc
                if parsed_birth_date > date.today():
                    raise CanonicalValidationError(
                        issues=[Issue(path="birthDate", issue="future_date")],
                        message="birthDate cannot be in the future.",
                    )
            if gender and str(gender).upper() not in {
                "MALE",
                "FEMALE",
                "OTHER",
                "UNKNOWN",
            }:
                raise CanonicalValidationError(
                    issues=[Issue(path="gender", issue="unsupported_value")],
                    message="gender must be MALE, FEMALE, OTHER, or UNKNOWN.",
                )
            stored = create_patient(
                tenant_id=tenant_id,
                emirates_id=normalized_emirates_id,
                full_name=str(full_name),
                actor=_actor(request),
                gender=str(gender) if gender else None,
                birth_date=birth_date,
                mrn=body.get("mrn"),
                city=body.get("city"),
                nationality=(
                    body.get("nationality", {}).get("code")
                    if isinstance(body.get("nationality"), dict)
                    else body.get("nationality")
                ),
            )
            row = Patient.objects.get(pk=stored["_row_id"])
            payload = patient_to_api(row, tenant_id=str(tenant_id))
            resp = Response(payload, status=status.HTTP_201_CREATED)
            resp["Location"] = f"/v1/patients/{payload['id']}"
            return _phi_headers(resp)
        except CanonicalValidationError as exc:
            return _error_response(exc, corr)
        except IntegrityError:
            existing = Patient.objects.filter(
                tenant_id=tenant_id,
                emirates_id_hash=hash_value(normalized_emirates_id),
            ).first()
            if existing is None:
                raise
            payload = {
                "error": {
                    "code": "PATIENT_ALREADY_EXISTS",
                    "message": "A patient with this Emirates ID already exists.",
                    "correlationId": corr,
                }
            }
            payload["existingPatient"] = patient_to_api(
                existing, tenant_id=str(tenant_id)
            )
            return _phi_headers(Response(payload, status=status.HTTP_409_CONFLICT))
        except ValueError as exc:
            return Response(
                {
                    "error": {
                        "code": "VALIDATION_FAILED",
                        "message": str(exc),
                        "correlationId": corr,
                    }
                },
                status=400,
            )


class PatientDetailView(APIView):
    """GET /patients/{id} · PATCH /patients/{id}."""

    def get(self, request: Request, patient_id: str) -> Response:
        corr = _correlation_id(request)
        try:
            tenant_id = _tenant_id(request, dict(request.query_params))
        except (CanonicalValidationError, ValueError):
            return Response(
                {"error": {"code": "VALIDATION_FAILED", "message": "invalid tenant"}},
                status=400,
            )
        row = _resolve_by_prefix(Patient, tenant_id, patient_id, "PAT")
        if row is None:
            return Response(
                {"error": {"code": "NOT_FOUND", "message": "Patient not found"}},
                status=404,
            )
        return _phi_headers(
            Response(patient_to_api(row, tenant_id=str(tenant_id)))
        )


class PatientLookupView(APIView):
    """POST /patients/lookup — match by hash, never by decrypt (API Spec §5.2)."""

    permission_classes = [CanAccessVisits]

    def post(self, request: Request) -> Response:
        corr = _correlation_id(request)
        body = request.data if isinstance(request.data, dict) else {}
        try:
            tenant_id = _authenticated_tenant_id(request, body)
            value = body.get("value")
            token = body.get("token")
            id_type = body.get("type") or "EMIRATES_ID"
            if value and token:
                raise CanonicalValidationError(
                    message="Supply value or token, not both",
                )
            if not value and not token:
                raise CanonicalValidationError(message="value or token is required")

            if value:
                if id_type == "EMIRATES_ID":
                    value = normalize_emirates_id(str(value))
                eid_hash = hash_value(value)
                row = Patient.objects.filter(
                    tenant_id=tenant_id, emirates_id_hash=eid_hash
                ).first()
            else:
                # Resolve token by scanning tokenize equality within tenant (stable token).
                ids = DefaultIdentifierService()
                row = None
                for candidate in Patient.objects.filter(tenant_id=tenant_id).iterator():
                    eid = candidate.get_emirates_id() or ""
                    if not eid:
                        continue
                    got = ids.tokenize(
                        tenant_id=str(tenant_id), id_type="EMIRATES_ID", value=eid
                    )
                    if got["token"] == token:
                        row = candidate
                        break
            if row is None:
                return Response(
                    {"error": {"code": "NOT_FOUND", "message": "Patient not found"}},
                    status=404,
                )
            return _phi_headers(
                Response(patient_to_api(row, tenant_id=str(tenant_id)))
            )
        except CanonicalValidationError as exc:
            return _error_response(exc, corr)


class PatientReidentifyView(APIView):
    """POST /patients/{id}/reidentify — audited clear identifier release."""

    def post(self, request: Request, patient_id: str) -> Response:
        corr = _correlation_id(request)
        body = request.data if isinstance(request.data, dict) else {}
        try:
            tenant_id = _tenant_id(request, body)
        except (CanonicalValidationError, ValueError):
            return Response(
                {"error": {"code": "VALIDATION_FAILED", "message": "invalid tenant"}},
                status=400,
            )
        # Scope gate: real Cognito scope check belongs with auth; Slice B audits intent.
        scopes = set(getattr(getattr(request, "auth", None), "scope", []) or [])
        if hasattr(request.user, "scopes"):
            scopes |= set(getattr(request.user, "scopes") or [])
        # Allow in DEBUG-style absence of scopes only when purpose is supplied.
        purpose = body.get("purpose")
        if not purpose:
            return Response(
                {
                    "error": {
                        "code": "DOMAIN_RULE_VIOLATION",
                        "message": "purpose is required for reidentify",
                        "correlationId": corr,
                    }
                },
                status=422,
            )
        if scopes and "identifiers:reidentify" not in scopes:
            return Response(
                {
                    "error": {
                        "code": "FORBIDDEN",
                        "message": "identifiers:reidentify scope required",
                        "correlationId": corr,
                    }
                },
                status=403,
            )

        row = _resolve_by_prefix(Patient, tenant_id, patient_id, "PAT")
        if row is None:
            return Response(
                {"error": {"code": "NOT_FOUND", "message": "Patient not found"}},
                status=404,
            )
        log_event(
            action="Canonical Put",
            detail=f"reidentify Patient/{row.id} purpose={purpose}",
            tenant=row.tenant,
            actor=_actor(request),
        )
        return _phi_headers(
            Response(
                patient_to_api(row, tenant_id=str(tenant_id), include_value=True)
            )
        )


class CoverageListCreateView(APIView):
    """GET /coverages · POST /coverages — API Spec §5.2."""

    permission_classes = [CanAccessVisits]

    def get(self, request: Request) -> Response:
        corr = _correlation_id(request)
        try:
            tenant_id = _authenticated_tenant_id(
                request, dict(request.query_params)
            )
        except (CanonicalValidationError, ValueError):
            return Response(
                {"error": {"code": "VALIDATION_FAILED", "message": "invalid tenant"}},
                status=400,
            )
        qs = Coverage.objects.filter(tenant_id=tenant_id).select_related("payer", "patient")
        patient_filter = request.query_params.get("filter[patientId]") or request.query_params.get(
            "patientId"
        )
        if patient_filter:
            patient = _resolve_by_prefix(Patient, tenant_id, patient_filter, "PAT")
            if patient is None:
                return Response({"data": [], "nextCursor": None, "hasMore": False})
            qs = qs.filter(patient=patient)
        data = [
            coverage_to_api(row, tenant_id=str(tenant_id)) for row in qs[:50]
        ]
        return _phi_headers(
            Response({"data": data, "nextCursor": None, "hasMore": False})
        )

    def post(self, request: Request) -> Response:
        corr = _correlation_id(request)
        body = request.data if isinstance(request.data, dict) else {}
        try:
            tenant_id = _authenticated_tenant_id(request, body)
            patient_id = body.get("patientId") or body.get("patient_id")
            payer = body.get("payer") or {}
            payer_code = (
                payer.get("code")
                if isinstance(payer, dict)
                else body.get("payer_code") or body.get("payerCode")
            )
            member = body.get("member") or {}
            member_id = (
                member.get("value")
                if isinstance(member, dict)
                else body.get("member_id") or body.get("memberId")
            )
            if not patient_id or not payer_code or not member_id:
                raise CanonicalValidationError(
                    message="patientId, payer.code, and member.value are required",
                )
            patient = _resolve_by_prefix(Patient, tenant_id, str(patient_id), "PAT")
            if patient is None or not patient.fhir_patient_id:
                return Response(
                    {"error": {"code": "NOT_FOUND", "message": "Patient not found"}},
                    status=404,
                )
            patient_fhir_id = patient.fhir_patient_id.replace("Patient/", "")
            period = body.get("period") or {}
            effective_from = period.get("start")
            effective_to = period.get("end")
            parsed_dates: dict[str, date] = {}
            for field, value in (
                ("period.start", effective_from),
                ("period.end", effective_to),
            ):
                if not value:
                    continue
                try:
                    parsed_dates[field] = date.fromisoformat(str(value))
                except ValueError as exc:
                    raise CanonicalValidationError(
                        issues=[Issue(path=field, issue="format")],
                        message=f"{field} must be a valid ISO date.",
                    ) from exc
            if (
                "period.start" in parsed_dates
                and "period.end" in parsed_dates
                and parsed_dates["period.end"] < parsed_dates["period.start"]
            ):
                raise CanonicalValidationError(
                    issues=[
                        Issue(
                            path="period.end",
                            issue="before_start",
                            http_status=422,
                        )
                    ],
                    message="Coverage end date cannot be before its start date.",
                )
            stored = create_coverage(
                tenant_id=tenant_id,
                patient_fhir_id=patient_fhir_id,
                payer_code=str(payer_code),
                member_id=str(member_id),
                actor=_actor(request),
                plan_name=body.get("planName") or body.get("plan_name"),
                effective_from=effective_from,
                effective_to=effective_to,
                status=body.get("status") or "active",
            )
            row = Coverage.objects.select_related("payer", "patient").get(
                pk=stored["_row_id"]
            )
            payload = coverage_to_api(row, tenant_id=str(tenant_id))
            resp = Response(payload, status=status.HTTP_201_CREATED)
            resp["Location"] = f"/v1/coverages/{payload['id']}"
            return _phi_headers(resp)
        except CanonicalValidationError as exc:
            return _error_response(exc, corr)
        except ValueError as exc:
            return Response(
                {
                    "error": {
                        "code": "DOMAIN_RULE_VIOLATION",
                        "message": str(exc),
                        "correlationId": corr,
                    }
                },
                status=422,
            )


class CoverageDetailView(APIView):
    def get(self, request: Request, coverage_id: str) -> Response:
        try:
            tenant_id = _tenant_id(request, dict(request.query_params))
        except (CanonicalValidationError, ValueError):
            return Response(
                {"error": {"code": "VALIDATION_FAILED", "message": "invalid tenant"}},
                status=400,
            )
        row = _resolve_by_prefix(Coverage, tenant_id, coverage_id, "COV")
        if row is None:
            return Response(
                {"error": {"code": "NOT_FOUND", "message": "Coverage not found"}},
                status=404,
            )
        row = Coverage.objects.select_related("payer", "patient").get(pk=row.pk)
        return _phi_headers(
            Response(coverage_to_api(row, tenant_id=str(tenant_id)))
        )
