"""
DRF exception handler — wired via REST_FRAMEWORK["EXCEPTION_HANDLER"].

Two response shapes coexist deliberately. Views mixing in
`apps.common.api.SpecApiView` (the specified resource API) get the Medexa API
Specification §3.11 envelope: `{"error": {code, message, details, correlationId}}`
with a §3.13 machine-readable code. The console's own endpoints keep DRF's
`{"detail": ...}`, because shipped clients branch on it.
"""
from __future__ import annotations

import logging
import uuid

from django.core.exceptions import ObjectDoesNotExist
from django.db import IntegrityError
from rest_framework import status
from rest_framework.exceptions import (
    APIException,
    NotAuthenticated,
    NotFound,
    PermissionDenied,
    ValidationError,
)
from rest_framework.response import Response
from rest_framework.views import exception_handler as _drf_exception_handler

from apps.common.api import ApiError, ErrorCode, error_body

logger = logging.getLogger(__name__)


def _wants_spec_envelope(context) -> bool:
    from apps.common.api import SpecApiView

    return isinstance(context.get("view"), SpecApiView)


def _validation_details(detail, prefix: str = "") -> list[dict]:
    """Flatten DRF's nested validation errors into §3.11 details[].

    `value` is deliberately never echoed: §3.11 forbids PHI in errors and the
    handler cannot tell an offending procedure code from an Emirates ID.
    """
    out: list[dict] = []
    if isinstance(detail, dict):
        for field, value in detail.items():
            out.extend(_validation_details(value, f"{prefix}.{field}" if prefix else str(field)))
    elif isinstance(detail, list):
        for i, value in enumerate(detail):
            if isinstance(value, (dict, list)):
                out.extend(_validation_details(value, f"{prefix}[{i}]"))
            else:
                out.append({"field": prefix, "issue": str(value)})
    else:
        out.append({"field": prefix, "issue": str(detail)})
    return out


def _code_for(exc, response) -> str:
    if isinstance(exc, ValidationError):
        return ErrorCode.VALIDATION_FAILED
    if isinstance(exc, (NotFound, ObjectDoesNotExist)):
        return ErrorCode.NOT_FOUND
    if isinstance(exc, NotAuthenticated):
        return ErrorCode.UNAUTHENTICATED
    if isinstance(exc, PermissionDenied):
        return ErrorCode.INSUFFICIENT_SCOPE
    if response is not None and response.status_code >= 500:
        return ErrorCode.INTERNAL_ERROR
    return ErrorCode.DOMAIN_RULE_VIOLATION


def api_exception_handler(exc, context):
    correlation_id = str(uuid.uuid4())
    spec = _wants_spec_envelope(context)

    if isinstance(exc, ApiError):
        body = error_body(
            exc.code, exc.message, details=exc.details, correlation_id=correlation_id
        )
        # ApiError is raised from shared service code that legacy views also
        # call, so it must degrade to the old shape off that surface.
        if not spec:
            body = {"detail": exc.message, "code": exc.code}
        return Response(body, status=exc.status_code)

    response = _drf_exception_handler(exc, context)

    if response is None:
        # A ValueError out of the service layer is a business-rule rejection,
        # not a crash: §3.12 makes that 422, since the request was understood
        # perfectly and refused by a domain rule.
        if isinstance(exc, ValueError):
            if spec:
                return Response(
                    error_body(
                        ErrorCode.DOMAIN_RULE_VIOLATION,
                        str(exc),
                        correlation_id=correlation_id,
                    ),
                    status=status.HTTP_422_UNPROCESSABLE_ENTITY,
                )
            return Response({"detail": str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        if isinstance(exc, IntegrityError):
            logger.exception("Integrity error [%s]", correlation_id)
            code, http = ErrorCode.DUPLICATE_RESOURCE, status.HTTP_409_CONFLICT
            if spec:
                return Response(
                    error_body(code, "A conflicting resource already exists.", correlation_id=correlation_id),
                    status=http,
                )
            return Response({"detail": "A conflicting resource already exists."}, status=http)
        return None

    if not spec:
        return response

    detail = getattr(exc, "detail", None)
    details = _validation_details(detail) if isinstance(exc, ValidationError) else []
    message = (
        "One or more fields failed validation."
        if isinstance(exc, ValidationError)
        else str(getattr(exc, "detail", exc) or APIException.default_detail)
    )
    response.data = error_body(
        _code_for(exc, response), message, details=details, correlation_id=correlation_id
    )
    return response
