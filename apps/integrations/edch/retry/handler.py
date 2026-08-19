"""
WP-51 — Celery task retry vs DLQ decision helper.
"""

from __future__ import annotations

import logging
from typing import Any

from apps.integrations.edch.retry.dlq import build_dlq_envelope, publish_to_dlq
from apps.integrations.edch.retry.policy import backoff_seconds, is_transient, retry_settings

logger = logging.getLogger(__name__)


def retry_countdown(task) -> int:
    return int(backoff_seconds(task.request.retries))


def handle_edch_task_failure(
    task,
    exc: BaseException,
    *,
    task_name: str | None = None,
    tenant_id: str | None = None,
    correlation_id: str | None = None,
    context: dict[str, Any] | None = None,
) -> None:
    """
    Retry transient failures with backoff; route terminal / exhausted retries to DLQ.

    Always re-raises after DLQ publish so Celery marks the task failed.
    """
    cfg = retry_settings()
    name = task_name or getattr(task, "name", "") or "edch.task"

    if is_transient(exc) and task.request.retries < cfg["max_attempts"]:
        raise task.retry(exc=exc, countdown=retry_countdown(task)) from exc

    envelope = build_dlq_envelope(
        task_name=name,
        task_id=str(task.request.id),
        exc=exc,
        retries=task.request.retries,
        tenant_id=tenant_id,
        correlation_id=correlation_id,
        context=context,
    )
    publish_to_dlq(envelope)
    logger.exception(
        "EDCH task failed terminally",
        extra={
            "task_name": name,
            "task_id": str(task.request.id),
            "tenant_id": tenant_id,
            "correlation_id": correlation_id,
            "retries": task.request.retries,
        },
    )
    raise exc
