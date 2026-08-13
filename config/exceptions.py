"""
config/exceptions.py

Project-wide DRF exception handler — wired via REST_FRAMEWORK["EXCEPTION_HANDLER"]
in settings.py.

Domain code raises domain exceptions. Nothing below this file knows or cares
about HTTP: conflicts.py raises RuleConflictError, learned.py raises
DraftInvalid, and neither imports rest_framework. This is the single place those
meanings are translated into status codes, so a new domain exception needs one
entry in one table rather than a try/except in every view that might raise it.

Lives in config/ rather than inside any one app because it maps exceptions from
several of them (apps.claims and apps.rules today). A handler for the whole
project sitting inside apps/rules would mean the rules app owns error handling
for claims — a layering inversion, and an import cycle waiting to happen.

The 400 / 422 / 409 split is deliberate and matters to automated callers:

  400  malformed input — fix it and retry
  422  understood perfectly, and semantically impossible — retrying identically
       will never work
  409  the request conflicts with the current state of the resource
"""
from __future__ import annotations

from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import exception_handler as drf_exception_handler

from apps.claims.exceptions import EmiratesIdValidationError, InvalidClaimTransition
from apps.rules.conditions import ConditionError
from apps.rules.conflicts import RuleConflictError
from apps.rules.learned import DraftInvalid, NotRulesEngineChange, PromotionError

_STATUS_BY_EXCEPTION: tuple[tuple[type[Exception], int], ...] = (
    # Order matters: subclasses before their base, because the first match wins.
    # DraftInvalid and NotRulesEngineChange both inherit PromotionError, so a
    # PromotionError entry placed first would swallow them and flatten three
    # distinct meanings into one status.
    (RuleConflictError, status.HTTP_409_CONFLICT),
    (NotRulesEngineChange, status.HTTP_422_UNPROCESSABLE_ENTITY),
    (DraftInvalid, status.HTTP_400_BAD_REQUEST),
    (PromotionError, status.HTTP_409_CONFLICT),
    (ConditionError, status.HTTP_400_BAD_REQUEST),
    (InvalidClaimTransition, status.HTTP_409_CONFLICT),
    (EmiratesIdValidationError, status.HTTP_400_BAD_REQUEST),
)


def _conflict_payload(exc: RuleConflictError) -> list[dict[str, str]]:
    """
    RuleConflictError carries its conflicts as structured data, so the 409 body
    can list each clashing pair and the exact dates they overlap. That is the
    difference between a reviewer seeing "409 Conflict" and a reviewer seeing
    which two rules disagree and which window to close.
    """
    return [
        {
            "left": conflict.left.code,
            "right": conflict.right.code,
            "overlap_start": conflict.overlap_start.isoformat(),
            "overlap_end": conflict.overlap_end.isoformat(),
        }
        for conflict in exc.conflicts
    ]


def api_exception_handler(exc, context):
    """
    Try DRF's own handler first, then fall back to the domain mapping.

    Order matters: DRF already handles ValidationError, NotFound, PermissionDenied
    and friends correctly, and re-implementing those would be strictly worse. Only
    when DRF returns None — meaning "not mine, this will become a 500" — do the
    domain exceptions get their chance.
    """
    response = drf_exception_handler(exc, context)
    if response is not None:
        return response

    for exception_type, status_code in _STATUS_BY_EXCEPTION:
        if isinstance(exc, exception_type):
            body: dict[str, object] = {
                "detail": str(exc),
                "code": type(exc).__name__,
            }
            if isinstance(exc, RuleConflictError):
                body["conflicts"] = _conflict_payload(exc)
            return Response(body, status=status_code)

    return None
