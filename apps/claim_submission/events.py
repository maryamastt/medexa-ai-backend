"""
Group H domain events — same fire-and-forget pattern as apps/preauth/events.py.

Swap the logger body for SNS/EventBridge later; callers keep the same
`emit()` signature so orchestration does not change when the broker lands.
"""
from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any
from uuid import UUID

logger = logging.getLogger("medexa.claim_submission.events")

_RECENT: list[dict[str, Any]] = []
_MAX_RECENT = 200

# API Spec / LLD observability types for Claim Submission.
EVENT_CLAIM_SUBMITTED = "claim.submitted"
EVENT_CLAIM_ACKNOWLEDGED = "claim.acknowledged"
EVENT_CLAIM_REJECTED = "claim.rejected"
EVENT_CLAIM_SUBMISSION_READY = "claim.submission_ready"
EVENT_CLAIM_REJECTION_ESCALATED = "claim.rejection_escalated"


def emit(event_type: str, *, tenant_id: UUID, correlation_id: str, payload: dict) -> None:
    row = {
        "type": event_type,
        "tenantId": str(tenant_id),
        "correlationId": correlation_id,
        "at": datetime.now(timezone.utc).isoformat(),
        "payload": payload,
    }
    _RECENT.append(row)
    if len(_RECENT) > _MAX_RECENT:
        del _RECENT[0 : len(_RECENT) - _MAX_RECENT]
    logger.info("claim_submission_event %s", row)


def recent_events(*, limit: int = 50) -> list[dict[str, Any]]:
    return list(_RECENT[-limit:])
