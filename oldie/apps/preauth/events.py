"""
PA-9 — Domain events (observability) + SLA clock helpers.

Backend: structured events for audit/metrics without coupling to a broker yet.
Swap emit() body for SNS/EventBridge later — same function signature (ports).
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import UUID

logger = logging.getLogger("medexa.preauth.events")

# In-process ring buffer for tests / local debug (bounded — O(1) memory).
_RECENT: list[dict[str, Any]] = []
_MAX_RECENT = 200


def emit(event_type: str, *, tenant_id: UUID, correlation_id: str, payload: dict) -> None:
    """
    Fire-and-forget structured event.
    Types (API Spec): preauth.assessed | pending_review | submitted | decided | reviewed
    """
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
    logger.info("preauth_event %s", row)


def recent_events(*, limit: int = 50) -> list[dict[str, Any]]:
    return list(_RECENT[-limit:])


# Dubai-style pre-auth submission SLA window (configurable later via settings).
DEFAULT_SLA = timedelta(hours=1)


@dataclass(frozen=True, slots=True)
class SlaStatus:
    started_at: datetime
    deadline_at: datetime
    remaining_seconds: int
    near_breach: bool
    breached: bool


def sla_status(
    *,
    started_at: datetime,
    now: datetime | None = None,
    window: timedelta = DEFAULT_SLA,
    near_breach_within: timedelta = timedelta(minutes=10),
) -> SlaStatus:
    """
    CS: pure time arithmetic — testable without DB.
    ML: near_breach feeds ΔSLA in WP-67 scorer (feature flag on assess).
    """
    now = now or datetime.now(timezone.utc)
    if started_at.tzinfo is None:
        started_at = started_at.replace(tzinfo=timezone.utc)
    deadline = started_at + window
    remaining = int((deadline - now).total_seconds())
    breached = remaining <= 0
    near = (not breached) and remaining <= int(near_breach_within.total_seconds())
    return SlaStatus(
        started_at=started_at,
        deadline_at=deadline,
        remaining_seconds=max(remaining, 0),
        near_breach=near,
        breached=breached,
    )
