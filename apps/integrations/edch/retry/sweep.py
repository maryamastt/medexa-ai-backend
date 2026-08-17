"""WP-51 — detect stuck / lost EDCH correlation rows."""

from __future__ import annotations

import logging
from datetime import timedelta

from django.conf import settings
from django.utils import timezone

from apps.integrations.edch.models import EdchCorrelation, EdchCorrelationStatus

logger = logging.getLogger(__name__)

_STUCK_STATUSES = (
    EdchCorrelationStatus.DISPATCHED,
    EdchCorrelationStatus.AWAITING_RESPONSE,
)


def sweep_stuck_correlations(*, hours: float | None = None) -> list[dict]:
    """
    Flag correlations awaiting a payer response beyond the configured window.

    Does not mutate clinical state — only logs and returns a summary for ops.
    """
    window = hours
    if window is None:
        window = float(getattr(settings, "EDCH_SWEEP_STUCK_HOURS", 24))
    cutoff = timezone.now() - timedelta(hours=window)
    qs = EdchCorrelation.objects.filter(
        status__in=_STUCK_STATUSES,
        updated_at__lt=cutoff,
    ).order_by("updated_at")[:500]
    rows = []
    for row in qs:
        item = {
            "correlation_id": row.correlation_id,
            "tenant_id": str(row.tenant_id),
            "purpose": row.purpose,
            "status": row.status,
            "updated_at": row.updated_at.isoformat(),
        }
        rows.append(item)
        logger.warning(
            "EDCH correlation appears stuck",
            extra={
                **item,
                "sender_id": row.sender_id,
                "receiver_id": row.receiver_id,
            },
        )
    return rows
