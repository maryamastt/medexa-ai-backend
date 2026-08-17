"""
WP-43 eligibility, WP-44 Prior.Request, WP-45 Claim.Submission async APIs
(API Spec §3.10 / §3.13).

POST queues CoverageEligibilityRequest → EDCH (202 Accepted).
GET returns OperationStatus.
"""

from __future__ import annotations

from rest_framework.parsers import JSONParser
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.common.api import (
    ApiError,
    ErrorCode,
    SpecApiView,
    accepted,
    idempotent_call,
    operation_status_body,
)
from apps.common.models import AsyncOperation
from apps.common.nesting import require_actor
from apps.eligibility.models import EligibilityCheck
from apps.integrations.edch.exceptions import (
    EdchClaimSubmissionError,
    EdchConnectivityError,
    EdchEligibilityError,
    EdchRoutingError,
    EdchScrubBlockedError,
    EdchSigningError,
    EdchTransportError,
)
from apps.integrations.edch.outbound.eligibility import enquiry_from_check, enquiry_from_fhir
from apps.integrations.edch.routing.payer_router import resolve_payer_route
from apps.integrations.tasks import (
    submit_claim_submission_task,
    submit_eligibility_task,
    submit_prior_request_task,
)

READ = "eligibility:read"
WRITE = "eligibility:write"


def _tenant_id(request):
    user = getattr(request, "user", None)
    return getattr(user, "tenant_id", None)


def _fhir_body(data: dict) -> dict | None:
    if data.get("resourceType") == "CoverageEligibilityRequest":
        return data
    nested = data.get("fhir")
    if isinstance(nested, dict) and (
        nested.get("resourceType") == "CoverageEligibilityRequest" or not nested.get("resourceType")
    ):
        return nested
    return None


class EligibilityEnquiryView(SpecApiView, APIView):
    """POST /api/integrations/edch/eligibility — 202 Accepted."""

    required_scopes = {"POST": WRITE}
    # FHIR CoverageEligibilityRequest is camelCase on the wire; do not snake_case it.
    parser_classes = [JSONParser]

    def post(self, request):
        actor = require_actor(request)
        tenant_id = _tenant_id(request) or actor.tenant_id
        return idempotent_call(
            request,
            endpoint="POST /api/integrations/edch/eligibility",
            tenant_id=tenant_id,
            operation=lambda: self._enqueue(request, tenant_id),
        )

    def _enqueue(self, request, tenant_id):
        data = request.data if isinstance(request.data, dict) else {}
        check_id = data.get("eligibilityCheckId") or data.get("eligibility_check_id")
        fhir = _fhir_body(data) if not check_id else None
        if not check_id and fhir is None:
            raise ApiError(
                ErrorCode.VALIDATION_FAILED,
                "Provide eligibilityCheckId or a CoverageEligibilityRequest body.",
            )

        try:
            if check_id:
                check = EligibilityCheck.objects.select_related(
                    "visit",
                    "visit__coverage",
                    "visit__coverage__payer",
                    "visit__coverage__tpa",
                    "case",
                    "case__coverage",
                    "case__coverage__payer",
                    "case__coverage__tpa",
                ).filter(pk=check_id, tenant_id=tenant_id).first()
                if check is None:
                    raise ApiError(
                        ErrorCode.NOT_FOUND, f"No eligibility check {check_id}."
                    )
                enquiry = enquiry_from_check(check)
            else:
                enquiry = enquiry_from_fhir(fhir, tenant_id=str(tenant_id))
            resolve_payer_route(enquiry.payer, enquiry.tpa)
        except ApiError:
            raise
        except (EdchEligibilityError, EdchRoutingError) as exc:
            raise ApiError(ErrorCode.VALIDATION_FAILED, str(exc)) from exc

        operation = AsyncOperation.open(
            tenant_id=tenant_id,
            kind="edch.eligibility.enquiry",
            resource_url="/api/integrations/edch/eligibility",
            status_path="/api/integrations/edch/eligibility/status",
        )
        submit_eligibility_task.delay(
            str(operation.id),
            str(tenant_id),
            str(check_id) if check_id else None,
            fhir,
        )
        operation.refresh_from_db()
        return accepted(operation)


class EligibilityEnquiryStatusView(SpecApiView, APIView):
    """GET /api/integrations/edch/eligibility/status/{operationId}."""

    required_scopes = {"GET": READ}

    def get(self, request, operation_id=None):
        tenant_id = _tenant_id(request)
        qs = AsyncOperation.objects.filter(operation_ref=operation_id)
        if tenant_id:
            qs = qs.filter(tenant_id=tenant_id)
        operation = qs.first()
        if operation is None:
            raise ApiError(ErrorCode.NOT_FOUND, f"No operation {operation_id}.")
        return Response(operation_status_body(operation))


class EligibilityCoverageResponseView(SpecApiView, APIView):
    """GET /api/integrations/edch/eligibility/{checkId}/response — persisted FHIR CER."""

    required_scopes = {"GET": READ}

    def get(self, request, check_id=None):
        tenant_id = _tenant_id(request)
        qs = EligibilityCheck.objects.filter(pk=check_id)
        if tenant_id:
            qs = qs.filter(tenant_id=tenant_id)
        check = qs.first()
        if check is None:
            raise ApiError(ErrorCode.NOT_FOUND, f"No eligibility check {check_id}.")
        fhir = check.fhir_coverageeligibilityresponse
        if not isinstance(fhir, dict) or not fhir:
            raise ApiError(
                ErrorCode.NOT_FOUND,
                "No CoverageEligibilityResponse persisted for this check.",
            )
        return Response(fhir)


def map_eligibility_error(exc: BaseException) -> tuple[str, str]:
    if isinstance(exc, (EdchRoutingError, EdchEligibilityError)):
        return ErrorCode.VALIDATION_FAILED, str(exc)
    if isinstance(exc, EdchTransportError):
        message = str(exc).lower()
        if "timeout" in message or "504" in message:
            return ErrorCode.DEPENDENCY_TIMEOUT, "EDCH did not respond in time."
        return ErrorCode.DEPENDENCY_UNAVAILABLE, "EDCH/DHPO adapter is unavailable."
    if isinstance(exc, EdchConnectivityError):
        return ErrorCode.DEPENDENCY_UNAVAILABLE, "EDCH/DHPO adapter is unavailable."
    return ErrorCode.INTERNAL_ERROR, "Eligibility enquiry failed."


PREAUTH_READ = "preauth:read"
PREAUTH_WRITE = "preauth:write"


def enqueue_prior_request(*, tenant_id, case_id) -> Response:
    from apps.claims.models import Case

    case = Case.objects.filter(pk=case_id, tenant_id=tenant_id).first()
    if case is None:
        raise ApiError(ErrorCode.NOT_FOUND, f"No case {case_id}.")
    operation = AsyncOperation.open(
        tenant_id=tenant_id,
        kind="edch.prior_request",
        resource_url=f"/api/cases/{case.id}/preauth",
        status_path="/api/integrations/edch/prior-request/status",
    )
    submit_prior_request_task.delay(str(operation.id), str(tenant_id), str(case.id))
    operation.refresh_from_db()
    return accepted(operation)


class PriorRequestView(SpecApiView, APIView):
    """POST /api/integrations/edch/prior-request — 202 Accepted."""

    required_scopes = {"POST": PREAUTH_WRITE}

    def post(self, request):
        actor = require_actor(request)
        tenant_id = _tenant_id(request) or actor.tenant_id
        return idempotent_call(
            request,
            endpoint="POST /api/integrations/edch/prior-request",
            tenant_id=tenant_id,
            operation=lambda: self._enqueue(request, tenant_id),
        )

    def _enqueue(self, request, tenant_id):
        data = request.data if isinstance(request.data, dict) else {}
        case_id = data.get("caseId") or data.get("case_id")
        if not case_id:
            raise ApiError(ErrorCode.VALIDATION_FAILED, "Provide caseId.")
        return enqueue_prior_request(tenant_id=tenant_id, case_id=case_id)


class PriorRequestStatusView(SpecApiView, APIView):
    """GET /api/integrations/edch/prior-request/status/{operationId}."""

    required_scopes = {"GET": PREAUTH_READ}

    def get(self, request, operation_id=None):
        tenant_id = _tenant_id(request)
        qs = AsyncOperation.objects.filter(operation_ref=operation_id)
        if tenant_id:
            qs = qs.filter(tenant_id=tenant_id)
        operation = qs.first()
        if operation is None:
            raise ApiError(ErrorCode.NOT_FOUND, f"No operation {operation_id}.")
        return Response(operation_status_body(operation))


def map_prior_request_error(exc: BaseException) -> tuple[str, str]:
    if isinstance(exc, EdchScrubBlockedError):
        return ErrorCode.SCRUB_BLOCKED, str(exc)
    if isinstance(exc, EdchClaimSubmissionError):
        if getattr(exc, "ecl_vr_id", None) == "ECL-VR-001":
            return ErrorCode.SCRUB_BLOCKED, str(exc)
        return ErrorCode.VALIDATION_FAILED, str(exc)
    if isinstance(exc, EdchRoutingError):
        return ErrorCode.VALIDATION_FAILED, str(exc)
    if isinstance(exc, EdchSigningError):
        return ErrorCode.DEPENDENCY_UNAVAILABLE, "Signing service is unavailable."
    if isinstance(exc, EdchTransportError):
        message = str(exc).lower()
        if "timeout" in message or "504" in message:
            return ErrorCode.DEPENDENCY_TIMEOUT, "EDCH did not respond in time."
        return ErrorCode.DEPENDENCY_UNAVAILABLE, "EDCH/DHPO adapter is unavailable."
    if isinstance(exc, EdchConnectivityError):
        return ErrorCode.DEPENDENCY_UNAVAILABLE, "EDCH/DHPO adapter is unavailable."
    return ErrorCode.INTERNAL_ERROR, "Prior request failed."


CLAIM_READ = "claims:read"
CLAIM_WRITE = "claims:write"


def enqueue_claim_submission(*, tenant_id, case_id) -> Response:
    from apps.claims.models import Case

    case = Case.objects.filter(pk=case_id, tenant_id=tenant_id).first()
    if case is None:
        raise ApiError(ErrorCode.NOT_FOUND, f"No case {case_id}.")
    operation = AsyncOperation.open(
        tenant_id=tenant_id,
        kind="edch.claim_submission",
        resource_url=f"/api/cases/{case.id}",
        status_path="/api/integrations/edch/claim-submission/status",
    )
    submit_claim_submission_task.delay(str(operation.id), str(tenant_id), str(case.id))
    operation.refresh_from_db()
    return accepted(operation)


class ClaimSubmissionView(SpecApiView, APIView):
    """POST /api/integrations/edch/claim-submission — 202 Accepted."""

    required_scopes = {"POST": CLAIM_WRITE}

    def post(self, request):
        actor = require_actor(request)
        tenant_id = _tenant_id(request) or actor.tenant_id
        return idempotent_call(
            request,
            endpoint="POST /api/integrations/edch/claim-submission",
            tenant_id=tenant_id,
            operation=lambda: self._enqueue(request, tenant_id),
        )

    def _enqueue(self, request, tenant_id):
        data = request.data if isinstance(request.data, dict) else {}
        case_id = data.get("caseId") or data.get("case_id")
        if not case_id:
            raise ApiError(ErrorCode.VALIDATION_FAILED, "Provide caseId.")
        return enqueue_claim_submission(tenant_id=tenant_id, case_id=case_id)


class ClaimSubmissionStatusView(SpecApiView, APIView):
    """GET /api/integrations/edch/claim-submission/status/{operationId}."""

    required_scopes = {"GET": CLAIM_READ}

    def get(self, request, operation_id=None):
        tenant_id = _tenant_id(request)
        qs = AsyncOperation.objects.filter(operation_ref=operation_id)
        if tenant_id:
            qs = qs.filter(tenant_id=tenant_id)
        operation = qs.first()
        if operation is None:
            raise ApiError(ErrorCode.NOT_FOUND, f"No operation {operation_id}.")
        return Response(operation_status_body(operation))


def map_claim_submission_error(exc: BaseException) -> tuple[str, str]:
    return map_prior_request_error(exc)
