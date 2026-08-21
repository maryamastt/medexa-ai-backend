"""
API Spec §3.11 error envelope — `{"error": {code, message, details,
correlationId, documentationUrl}}` — every error response, from any
endpoint, uses this same shape (§3.11 p.21: "Error responses are never
bespoke per operation").

Scoped to `apps/claim_submission` only, per explicit instruction — checked
the rest of the codebase and **no app implements this envelope yet**
(no shared DRF exception handler, no `correlationId` anywhere). That's a
pre-existing, platform-wide gap this change does not attempt to fix outside
Group H. `correlationId` here is generated per-response with `uuid4()`
since there's no request-scoped correlation-id middleware yet to read one
from; swap point is this one function, once that middleware exists.
"""
from __future__ import annotations

import uuid

from rest_framework.response import Response


def error_response(code: str, message: str, *, status_code: int, details: list[dict] | None = None) -> Response:
    body: dict = {
        "error": {
            "code": code,
            "message": message,
            "correlationId": str(uuid.uuid4()),
        }
    }
    if details:
        body["error"]["details"] = details
    return Response(body, status=status_code)


def blocked_response(exc, *, status_code: int) -> Response:
    """`ClaimAssemblyBlocked` -> the §3.11 envelope. `details[]` is a
    best-effort projection of the free-text blocker list onto the spec's
    `{field, issue, value}` shape — `_collect_upstream_blockers` doesn't
    track a field-level JSON path per blocker today, so only `issue` (the
    blocker text itself) is populated. Documented simplification, see
    MOCK-DATA-LEDGER.md."""
    return error_response(
        exc.error_code,
        str(exc),
        status_code=status_code,
        details=[{"issue": blocker} for blocker in exc.blockers],
    )


def scrub_blocked_response(exc, *, status_code: int) -> Response:
    """`ClaimScrubBlocked` -> the §3.11 envelope, `details[]` shaped to
    match the API Spec §5.7 p.62 `422 SCRUB_BLOCKED` example exactly:
    `{"field": "serviceLines[1].code", "issue": "ECL-VR-031", "value":
    "Replace 99999 with a valid CPT code..."}` — i.e. `issue` carries the
    BRVR rule id and `value` carries `requiredFix`, not the generic "issue
    = short problem code, value = offending value" reading §3.11 gives for
    every other endpoint. Matched verbatim to that one example rather than
    reinterpreted, since it's the most literal spec text available for this
    specific error."""
    return error_response(
        exc.error_code,
        str(exc),
        status_code=status_code,
        details=[
            {"field": blocker["field"], "issue": blocker["ruleId"], "value": blocker["requiredFix"]}
            for blocker in exc.scrub_result["blockers"]
        ],
    )
