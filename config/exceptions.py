"""
DRF `EXCEPTION_HANDLER` (config/settings.py `REST_FRAMEWORK["EXCEPTION_HANDLER"]`)
implementing the API Specification §3.11 p.21 error envelope:

    {"error": {"code", "message", "details", "correlationId", "documentationUrl"}}

This file was referenced by `settings.py` but did not exist — any
unhandled/DRF-raised exception (permission denial, `Http404`, DRF
`ValidationError`, etc.) would have crashed with an `ImportError` the first
time DRF actually needed to call the configured handler, instead of
returning a normal error response. Found while building the §3.11 envelope
for `apps/claim_submission` (WP-71/72) and fixed here since it's the one
place DRF error handling for the *entire* platform actually needs it —
no other app's business logic is touched.

Scope: this only reshapes what DRF's *default* exception handling already
produces (permission/auth/not-found/validation errors it raises itself) into
the spec envelope. Views that catch a domain exception themselves and build
their own `Response(...)` (e.g. `apps/claim_submission/errors.py` for
`ClaimAssemblyBlocked`) never reach this handler at all — those must build
the same envelope shape themselves, which is what `errors.py` already does.
"""
from __future__ import annotations

import uuid

from rest_framework.exceptions import APIException
from rest_framework.views import exception_handler as drf_default_exception_handler

# DRF/Django exception class -> §3.13 platform error code. Anything not
# listed falls back to the class-name-derived default below.
_CODE_BY_EXCEPTION_CLASS = {
    "NotFound": "NOT_FOUND",
    "Http404": "NOT_FOUND",
    "PermissionDenied": "INSUFFICIENT_SCOPE",
    "NotAuthenticated": "UNAUTHENTICATED",
    "AuthenticationFailed": "TOKEN_INVALID",
    "ValidationError": "VALIDATION_FAILED",
    "ParseError": "VALIDATION_FAILED",
    "MethodNotAllowed": "VALIDATION_FAILED",
    "UnsupportedMediaType": "VALIDATION_FAILED",
    "Throttled": "RATE_LIMITED",
}


def _error_code_for(exc: Exception) -> str:
    return _CODE_BY_EXCEPTION_CLASS.get(type(exc).__name__, "DOMAIN_RULE_VIOLATION")


def _flatten_details(detail) -> list[dict]:
    """DRF's default `ValidationError.detail` is `{field: [messages]}` or a
    plain list/string — flatten any shape into the spec's
    `{field, issue}[]` (§3.11 p.22)."""
    if isinstance(detail, dict):
        details = []
        for field, messages in detail.items():
            messages = messages if isinstance(messages, list) else [messages]
            details.extend({"field": field, "issue": str(m)} for m in messages)
        return details
    if isinstance(detail, list):
        return [{"issue": str(m)} for m in detail]
    return [{"issue": str(detail)}]


def api_exception_handler(exc, context):
    response = drf_default_exception_handler(exc, context)
    if response is None:
        return None  # not a DRF-recognized exception — let Django's 500 path handle it

    detail = getattr(exc, "detail", str(exc))
    body = {
        "error": {
            "code": _error_code_for(exc),
            "message": detail if isinstance(detail, str) else "Request failed validation.",
            "correlationId": str(uuid.uuid4()),
        }
    }
    if isinstance(exc, APIException) and not isinstance(detail, str):
        body["error"]["details"] = _flatten_details(detail)

    response.data = body
    return response
