"""
Cross-cutting API conventions from Medexa-API-Specification.pdf chapters 3 and 4.

These are opt-in per view rather than global REST_FRAMEWORK defaults: the
console's own endpoints predate the specification and are consumed by shipped
clients, so switching the project-wide renderer/paginator would rewrite every
existing payload at once. Views serving the specified resource API mix in
`SpecApiView`; everything else is untouched.
"""
from __future__ import annotations

import hashlib
import json
import uuid
from decimal import Decimal

from rest_framework import status
from rest_framework.exceptions import APIException
from rest_framework.pagination import CursorPagination
from rest_framework.parsers import JSONParser
from rest_framework.renderers import JSONRenderer

# ---------------------------------------------------------------------------
# §3.13 Error-code catalogue
# ---------------------------------------------------------------------------


class ErrorCode:
    """Platform-wide codes (§3.13). Clients branch on these, never on message."""

    NOT_FOUND = "NOT_FOUND"
    VALIDATION_FAILED = "VALIDATION_FAILED"
    INVALID_PARAMETER = "INVALID_PARAMETER"
    INVALID_FILTER_FIELD = "INVALID_FILTER_FIELD"
    INVALID_SORT_FIELD = "INVALID_SORT_FIELD"
    CURSOR_EXPIRED = "CURSOR_EXPIRED"
    UNAUTHENTICATED = "UNAUTHENTICATED"
    INSUFFICIENT_SCOPE = "INSUFFICIENT_SCOPE"
    DOMAIN_RULE_VIOLATION = "DOMAIN_RULE_VIOLATION"
    INVALID_STATE_TRANSITION = "INVALID_STATE_TRANSITION"
    DUPLICATE_RESOURCE = "DUPLICATE_RESOURCE"
    VERSION_CONFLICT = "VERSION_CONFLICT"
    PRECONDITION_REQUIRED = "PRECONDITION_REQUIRED"
    IDEMPOTENCY_KEY_CONFLICT = "IDEMPOTENCY_KEY_CONFLICT"
    IDEMPOTENCY_KEY_REUSED = "IDEMPOTENCY_KEY_REUSED"
    IDEMPOTENCY_IN_PROGRESS = "IDEMPOTENCY_IN_PROGRESS"
    INTERNAL_ERROR = "INTERNAL_ERROR"
    DEPENDENCY_UNAVAILABLE = "DEPENDENCY_UNAVAILABLE"


_STATUS_FOR_CODE = {
    ErrorCode.NOT_FOUND: status.HTTP_404_NOT_FOUND,
    ErrorCode.VALIDATION_FAILED: status.HTTP_400_BAD_REQUEST,
    ErrorCode.INVALID_PARAMETER: status.HTTP_400_BAD_REQUEST,
    ErrorCode.INVALID_FILTER_FIELD: status.HTTP_400_BAD_REQUEST,
    ErrorCode.INVALID_SORT_FIELD: status.HTTP_400_BAD_REQUEST,
    ErrorCode.CURSOR_EXPIRED: status.HTTP_400_BAD_REQUEST,
    ErrorCode.UNAUTHENTICATED: status.HTTP_401_UNAUTHORIZED,
    ErrorCode.INSUFFICIENT_SCOPE: status.HTTP_403_FORBIDDEN,
    ErrorCode.DOMAIN_RULE_VIOLATION: status.HTTP_422_UNPROCESSABLE_ENTITY,
    ErrorCode.INVALID_STATE_TRANSITION: status.HTTP_422_UNPROCESSABLE_ENTITY,
    ErrorCode.DUPLICATE_RESOURCE: status.HTTP_409_CONFLICT,
    ErrorCode.VERSION_CONFLICT: status.HTTP_409_CONFLICT,
    ErrorCode.PRECONDITION_REQUIRED: 428,
    ErrorCode.IDEMPOTENCY_KEY_CONFLICT: status.HTTP_409_CONFLICT,
    ErrorCode.IDEMPOTENCY_KEY_REUSED: status.HTTP_422_UNPROCESSABLE_ENTITY,
    ErrorCode.IDEMPOTENCY_IN_PROGRESS: status.HTTP_409_CONFLICT,
    ErrorCode.INTERNAL_ERROR: status.HTTP_500_INTERNAL_SERVER_ERROR,
    ErrorCode.DEPENDENCY_UNAVAILABLE: status.HTTP_503_SERVICE_UNAVAILABLE,
}


class ApiError(APIException):
    """An error carrying a §3.13 code, rendered into the §3.11 envelope."""

    def __init__(self, code: str, message: str, *, details: list[dict] | None = None):
        self.code = code
        self.message = message
        self.details = details or []
        self.status_code = _STATUS_FOR_CODE.get(code, status.HTTP_400_BAD_REQUEST)
        super().__init__(detail=message)


def error_body(code: str, message: str, *, details=None, correlation_id: str = "") -> dict:
    """The §3.11 envelope. Identical at every status, from every endpoint."""
    return {
        "error": {
            "code": code,
            "message": message,
            "details": details or [],
            "correlationId": correlation_id or str(uuid.uuid4()),
        }
    }


# ---------------------------------------------------------------------------
# §4.1 camelCase JSON (spec property names) — snake_case stays internal
# ---------------------------------------------------------------------------

# Keys whose *values* are opaque caller-supplied payloads: recursing into them
# would rewrite data the client owns (ERA rows, rule inputs, evidence blobs).
_OPAQUE_KEYS = {"payload", "inputsRef", "inputs_ref", "evidence", "detail"}


def to_camel(name: str) -> str:
    head, *rest = name.split("_")
    return head + "".join(word[:1].upper() + word[1:] for word in rest)


def to_snake(name: str) -> str:
    out = []
    for ch in name:
        if ch.isupper():
            out.append("_")
            out.append(ch.lower())
        else:
            out.append(ch)
    return "".join(out)


def _rekey(data, fn):
    if isinstance(data, dict):
        return {
            fn(k): (v if k in _OPAQUE_KEYS else _rekey(v, fn))
            for k, v in data.items()
        }
    if isinstance(data, (list, tuple)):
        return [_rekey(v, fn) for v in data]
    return data


def camelize(data):
    return _rekey(data, to_camel)


def underscoreize(data):
    return _rekey(data, to_snake)


class CamelCaseJSONRenderer(JSONRenderer):
    def render(self, data, accepted_media_type=None, renderer_context=None):
        return super().render(camelize(data), accepted_media_type, renderer_context)


class CamelCaseJSONParser(JSONParser):
    def parse(self, stream, media_type=None, parser_context=None):
        return underscoreize(super().parse(stream, media_type, parser_context))


# ---------------------------------------------------------------------------
# §4.2 / §4.3 / §4.4 primitives
# ---------------------------------------------------------------------------


def money(amount, currency: str = "AED") -> dict:
    """§4.3 — a decimal *string*, never a JSON number (a fils of float drift is a
    reconciliation defect)."""
    value = Decimal(str(amount if amount is not None else "0")).quantize(Decimal("0.01"))
    return {"amount": f"{value}", "currency": currency}


def codeable(system: str, code: str, display: str = "", version: str = "") -> dict | None:
    """§4.4 — a bare code is ambiguous across code sets, so it always travels
    with its system."""
    if not code:
        return None
    out = {"system": system, "code": code}
    if display:
        out["display"] = display
    if version:
        out["version"] = version
    return out


def screaming(value: str) -> str:
    """§4.2 — enums are SCREAMING_SNAKE_CASE on the wire. The database keeps the
    LLD §3.5 spelling ('Short-paid'), so the projection happens here."""
    if not value:
        return ""
    return str(value).replace("-", "_").replace(" ", "_").upper()


def actor_ref(actor, *, kind: str = "") -> dict:
    """§4.8 ActorRef."""
    if actor is None:
        return {"kind": "SYSTEM", "id": "system"}
    if isinstance(actor, str):
        is_agent = actor.startswith("agent:")
        return {
            "kind": kind or ("AGENT" if is_agent else "SYSTEM"),
            "id": actor,
            "displayName": actor,
        }
    return {
        "kind": kind or "HUMAN",
        "id": str(getattr(actor, "pk", "")),
        "displayName": getattr(actor, "display_name", "") or getattr(actor, "email", ""),
    }


def audit_stamp(obj) -> dict:
    """§4.8 AuditStamp, including the row version backing the ETag (§3.7)."""
    return {
        "createdAt": getattr(obj, "created_at", None),
        "updatedAt": getattr(obj, "updated_at", None),
        "createdBy": actor_ref(getattr(obj, "created_by", "") or None),
        "updatedBy": actor_ref(getattr(obj, "updated_by", "") or None),
        "version": row_version(obj),
    }


# ---------------------------------------------------------------------------
# §3.7 Optimistic concurrency
# ---------------------------------------------------------------------------


def row_version(obj) -> str:
    """ETag source. §3.1.3 gives no integer version column, so the version is
    derived from the row's identity + last-modified stamp, which changes on
    exactly the same events an incrementing counter would."""
    updated = getattr(obj, "updated_at", None) or getattr(obj, "created_at", None)
    seed = f"{getattr(obj, 'pk', '')}:{updated.isoformat() if updated else ''}"
    return hashlib.sha256(seed.encode()).hexdigest()[:16]


def check_if_match(request, obj, *, required: bool = False) -> None:
    """Enforce §3.7. Raises PRECONDITION_REQUIRED / VERSION_CONFLICT."""
    supplied = (request.headers.get("If-Match") or "").strip().strip('"')
    if not supplied:
        if required:
            raise ApiError(
                ErrorCode.PRECONDITION_REQUIRED,
                "If-Match is mandatory for this operation.",
            )
        return
    if supplied != row_version(obj):
        raise ApiError(
            ErrorCode.VERSION_CONFLICT,
            "The resource was modified by another request. Re-read and retry.",
        )


# ---------------------------------------------------------------------------
# §3.4 Pagination — cursor only; offsets skip/duplicate rows on a live worklist
# ---------------------------------------------------------------------------


class SpecCursorPagination(CursorPagination):
    page_size = 25
    max_page_size = 100
    page_size_query_param = "limit"
    cursor_query_param = "cursor"
    ordering = "-created_at"

    def get_ordering(self, request, queryset, view):
        # The view has already applied the caller's allow-listed `sort` (§3.5)
        # and tie-broken it by id; honour that rather than the class default,
        # which would silently re-sort the page the cursor was cut from.
        existing = getattr(queryset.query, "order_by", None)
        return tuple(existing) if existing else super().get_ordering(request, queryset, view)

    def get_page_size(self, request):
        raw = request.query_params.get(self.page_size_query_param)
        if raw is None:
            return self.page_size
        try:
            value = int(raw)
        except (TypeError, ValueError):
            raise ApiError(ErrorCode.VALIDATION_FAILED, "limit must be an integer.") from None
        # §3.4: "A value above the endpoint's maximum is rejected 400, not
        # silently clamped."
        if value < 1 or value > self.max_page_size:
            raise ApiError(
                ErrorCode.VALIDATION_FAILED,
                f"limit must be between 1 and {self.max_page_size}.",
            )
        return value

    def get_paginated_response(self, data):
        from rest_framework.response import Response

        next_url = self.get_next_link()
        cursor = ""
        if next_url:
            from urllib.parse import parse_qs, urlparse

            cursor = parse_qs(urlparse(next_url).query).get(self.cursor_query_param, [""])[0]
        return Response(
            {"data": data, "nextCursor": cursor or None, "hasMore": bool(next_url)}
        )


def paginate(view, queryset, serializer_cls, request, **serializer_kwargs):
    """§4.7 CollectionResponse for a plain APIView."""
    paginator = SpecCursorPagination()
    page = paginator.paginate_queryset(queryset, request, view=view)
    data = serializer_cls(page, many=True, **serializer_kwargs).data
    return paginator.get_paginated_response(data)


# ---------------------------------------------------------------------------
# §3.6 Idempotency
# ---------------------------------------------------------------------------


def request_fingerprint(request) -> str:
    body = request.data if isinstance(request.data, (dict, list)) else {}
    return hashlib.sha256(json.dumps(body, sort_keys=True, default=str).encode()).hexdigest()


def idempotent(request, *, tenant_id, required: bool = False):
    """Look up (or claim) the Idempotency-Key for this request.

    Returns `(record, replayed_response)`. When `replayed_response` is not None
    the caller must return it verbatim; otherwise it runs the operation and
    calls `record.complete(...)`. Keys are persisted (not cached) so one
    survives a restart, per §3.6.

    The key is bound to the *concrete* request path, not the route template.
    Binding it to the template let one key posted against two different cases
    with the same (empty) body replay the first case's response, so the second
    payment silently never happened.
    """
    from apps.common.models import IdempotencyRecord

    key = (request.headers.get("Idempotency-Key") or "").strip()
    if not key:
        if required:
            raise ApiError(
                ErrorCode.VALIDATION_FAILED,
                "Idempotency-Key header is required for this operation.",
                details=[{"field": "Idempotency-Key", "issue": "required"}],
            )
        return None, None
    if len(key) > 255:
        raise ApiError(
            ErrorCode.VALIDATION_FAILED,
            "Idempotency-Key must be at most 255 characters.",
            details=[{"field": "Idempotency-Key", "issue": "too_long"}],
        )
    return IdempotencyRecord.claim(
        key=key,
        tenant_id=tenant_id,
        endpoint=f"{request.method} {request.path}",
        fingerprint=request_fingerprint(request),
    )


def idempotent_call(request, *, tenant_id, operation, required: bool = True):
    """Run `operation` under an Idempotency-Key, or replay its earlier result.

    Resolving the key before the operation matters for endpoints that also
    require If-Match: a retry must replay the stored response, and re-checking
    the precondition first would reject it with VERSION_CONFLICT, because the
    original attempt already bumped the row the caller's ETag came from.
    """
    record, replay = idempotent(request, tenant_id=tenant_id, required=required)
    if replay is not None:
        return replay
    if record is None:
        return operation()
    try:
        response = operation()
    except Exception:
        record.release()
        raise
    return record.complete(response)


# ---------------------------------------------------------------------------
# §2.7 Scopes
# ---------------------------------------------------------------------------


def principal_scopes(request) -> set[str]:
    user = getattr(request, "user", None)
    if user is None or not getattr(user, "is_authenticated", False):
        return set()
    scopes: set[str] = set()
    for role in getattr(user, "roles", None).all() if hasattr(user, "roles") else []:
        scopes.update(role.scopes or [])
    scopes.update(getattr(user, "scopes", None) or [])
    return scopes


class ScopeRequired:
    """DRF permission enforcing §2.7 scope grants.

    Views declare `required_scopes = {"GET": "reconciliation:read", ...}`.
    Fails open only when AUTH_REQUIRED is off (local development), because
    without a token there is no principal to hold a scope in the first place.
    """

    def has_permission(self, request, view):
        from apps.accounts.permissions import auth_disabled

        if auth_disabled():
            return True
        required = (getattr(view, "required_scopes", None) or {}).get(request.method)
        if not required:
            return True
        if required in principal_scopes(request):
            return True
        raise ApiError(
            ErrorCode.INSUFFICIENT_SCOPE, f"Required scope not held: {required}"
        )

    def has_object_permission(self, request, view, obj):
        return True


# ---------------------------------------------------------------------------
# §3.10 Async operations
# ---------------------------------------------------------------------------


def operation_status_body(op) -> dict:
    """§4.7 OperationStatus."""
    body = {
        "operationId": op.operation_ref,
        "status": op.status,
        "resource": op.resource_url,
        "statusUrl": op.status_url,
        "submittedAt": op.submitted_at,
    }
    if op.completed_at:
        body["completedAt"] = op.completed_at
    if op.error:
        body["error"] = op.error
    return body


def accepted(op):
    """202 + Location, per §3.10."""
    from rest_framework.response import Response

    response = Response(operation_status_body(op), status=status.HTTP_202_ACCEPTED)
    response["Location"] = op.status_url
    return response


class SpecApiView:
    """Mixin applying the spec's wire conventions to a view.

    Deliberately not a global REST_FRAMEWORK default — see module docstring.
    """

    renderer_classes = [CamelCaseJSONRenderer]
    parser_classes = [CamelCaseJSONParser]
    permission_classes = [ScopeRequired]
    required_scopes: dict[str, str] = {}

    def etag_response(self, body, obj, **kwargs):
        from rest_framework.response import Response

        response = Response(body, **kwargs)
        response["ETag"] = f'"{row_version(obj)}"'
        # §3.3 — clinical and identifier-bearing payloads are never cached.
        response["Cache-Control"] = "no-store"
        return response
