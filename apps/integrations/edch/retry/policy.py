"""
WP-51 — classify EDCH failures and compute retry backoff.

Transient: network / timeout / 5xx / throttle — retry with jitter.
Terminal: auth, schema, duplicate, inbound translation — no blind retry.
"""

from __future__ import annotations

import random
from typing import Any

from django.conf import settings

from apps.integrations.edch.exceptions import (
    EdchAuthError,
    EdchClaimSubmissionError,
    EdchConfigurationError,
    EdchConnectivityError,
    EdchCredentialError,
    EdchEligibilityError,
    EdchInboundError,
    EdchRoutingError,
    EdchSenderIdError,
    EdchSigningError,
    EdchTransportError,
    EdchWebhookAuthError,
)

TRANSIENT = "transient"
TERMINAL = "terminal"

_TERMINAL_TYPES = (
    EdchAuthError,
    EdchCredentialError,
    EdchConfigurationError,
    EdchSenderIdError,
    EdchRoutingError,
    EdchEligibilityError,
    EdchClaimSubmissionError,
    EdchSigningError,
    EdchInboundError,
    EdchWebhookAuthError,
    ValueError,
)


def classify_edch_error(exc: BaseException) -> str:
    if isinstance(exc, _TERMINAL_TYPES):
        return TERMINAL
    if isinstance(exc, EdchTransportError):
        return TERMINAL if isinstance(exc, EdchWebhookAuthError) else TRANSIENT
    if isinstance(exc, EdchConnectivityError):
        return TRANSIENT
    message = str(exc).lower()
    if any(token in message for token in ("timeout", "timed out", "503", "504", "429", "throttle")):
        return TRANSIENT
    if any(token in message for token in ("401", "403", "schema", "duplicate", "invalid")):
        return TERMINAL
    return TRANSIENT


def is_transient(exc: BaseException) -> bool:
    return classify_edch_error(exc) == TRANSIENT


def retry_settings() -> dict[str, Any]:
    return {
        "max_attempts": int(getattr(settings, "EDCH_RETRY_MAX_ATTEMPTS", 5)),
        "base_delay_seconds": float(getattr(settings, "EDCH_RETRY_BASE_DELAY_SECONDS", 2)),
        "max_delay_seconds": float(getattr(settings, "EDCH_RETRY_MAX_DELAY_SECONDS", 300)),
    }


def backoff_seconds(attempt: int, *, base: float | None = None, max_delay: float | None = None) -> float:
    cfg = retry_settings()
    base_delay = base if base is not None else cfg["base_delay_seconds"]
    cap = max_delay if max_delay is not None else cfg["max_delay_seconds"]
    delay = min(cap, base_delay * (2**max(0, attempt)))
    jitter = 0.5 + random.random()
    return delay * jitter
