"""
Group E domain events (API Spec §6).

In-process emission; EventBridge publish is confirm-with-ops. Payloads carry
references only — no MemberID / EmiratesID.
"""

from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any
from uuid import uuid4

from django.dispatch import Signal

logger = logging.getLogger(__name__)

edch_domain_event = Signal()

ELIGIBILITY_RESPONSE_RECEIVED = "eligibility.response.received"
PREAUTH_REQUESTED = "preauth.requested"
PREAUTH_DECISION_RECEIVED = "preauth.decision.received"
CLAIM_SUBMITTED = "claim.submitted"
REMITTANCE_RECEIVED = "remittance.received"
EDCH_TASK_FAILED = "edch.task.failed"


def emit_edch_event(
    event_type: str,
    *,
    tenant_id: str,
    correlation_id: str | None = None,
    resource_type: str,
    resource_id: str,
    payload: dict[str, Any] | None = None,
) -> dict[str, Any]:
    event = {
        "eventType": event_type,
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "tenantId": str(tenant_id),
        "correlationId": correlation_id or str(uuid4()),
        "actor": {
            "kind": "SYSTEM",
            "id": "adapter",
            "displayName": "eClaimLink Adapter",
        },
        "resource": {"type": resource_type, "id": str(resource_id)},
        "payload": payload or {},
    }
    logger.info(
        "EDCH domain event",
        extra={
            "event_type": event_type,
            "tenant_id": str(tenant_id),
            "correlation_id": event["correlationId"],
            "resource_type": resource_type,
            "resource_id": str(resource_id),
        },
    )
    edch_domain_event.send(sender=event_type, event=event)
    return event
