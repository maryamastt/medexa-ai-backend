"""
WP-51 — dead-letter routing after retry exhaustion.

Publishes a PHI-safe envelope to SQS DLQ (when configured) and emits an ops
alert via ``edch.task.failed``. Never includes XML bodies or MemberID.
"""

from __future__ import annotations

import json
import logging
from dataclasses import asdict, dataclass, field
from typing import Any, Protocol

from django.conf import settings

from apps.integrations.edch.conf import get_edch_settings
from apps.integrations.edch.events import EDCH_TASK_FAILED, emit_edch_event
from apps.integrations.edch.exceptions import EdchConfigurationError
from apps.integrations.edch.retry.policy import TERMINAL, TRANSIENT, classify_edch_error

logger = logging.getLogger(__name__)

_PHI_KEYS = frozenset(
    {
        "xml",
        "xml_b64",
        "body",
        "member_id",
        "memberid",
        "emirates_id",
        "emiratesid",
    }
)


class SqsSender(Protocol):
    def send_message(
        self,
        *,
        QueueUrl: str,
        MessageBody: str,
        MessageAttributes: dict[str, Any] | None = None,
    ) -> dict[str, Any]: ...


class Boto3SqsSender:
    def __init__(self, client: Any | None = None, *, region: str | None = None):
        self._client = client
        self._region = region

    def _sqs(self) -> Any:
        if self._client is not None:
            return self._client
        try:
            import boto3
        except ImportError as exc:
            raise EdchConfigurationError(
                "boto3 is required for EDCH_DLQ_MODE=sqs."
            ) from exc
        region = self._region or get_edch_settings().aws_region
        self._client = boto3.client("sqs", region_name=region)
        return self._client

    def send_message(
        self,
        *,
        QueueUrl: str,
        MessageBody: str,
        MessageAttributes: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        kwargs: dict[str, Any] = {"QueueUrl": QueueUrl, "MessageBody": MessageBody}
        if MessageAttributes:
            kwargs["MessageAttributes"] = MessageAttributes
        return self._sqs().send_message(**kwargs)


@dataclass(slots=True)
class DlqEnvelope:
    task_name: str
    task_id: str
    failure_class: str
    error_type: str
    error_message: str
    retries: int
    tenant_id: str | None = None
    correlation_id: str | None = None
    context: dict[str, Any] = field(default_factory=dict)

    def __repr__(self) -> str:
        return (
            f"DlqEnvelope(task_name={self.task_name!r}, failure_class={self.failure_class!r}, "
            f"retries={self.retries}, tenant_id={self.tenant_id!r})"
        )


def _sanitize_context(context: dict[str, Any] | None) -> dict[str, Any]:
    if not context:
        return {}
    clean: dict[str, Any] = {}
    for key, value in context.items():
        lowered = str(key).lower()
        if lowered in _PHI_KEYS or "secret" in lowered or "password" in lowered:
            continue
        if isinstance(value, (str, int, float, bool)) or value is None:
            clean[str(key)] = value
        elif isinstance(value, dict):
            nested = _sanitize_context(value)
            if nested:
                clean[str(key)] = nested
    return clean


def build_dlq_envelope(
    *,
    task_name: str,
    task_id: str,
    exc: BaseException,
    retries: int,
    tenant_id: str | None = None,
    correlation_id: str | None = None,
    context: dict[str, Any] | None = None,
) -> DlqEnvelope:
    failure_class = classify_edch_error(exc)
    return DlqEnvelope(
        task_name=task_name,
        task_id=task_id,
        failure_class=failure_class,
        error_type=type(exc).__name__,
        error_message=str(exc)[:500],
        retries=retries,
        tenant_id=str(tenant_id) if tenant_id else None,
        correlation_id=correlation_id,
        context=_sanitize_context(context),
    )


def dlq_settings() -> dict[str, Any]:
    mode = str(getattr(settings, "EDCH_DLQ_MODE", "log") or "log").lower()
    if mode not in {"log", "sqs"}:
        mode = "log"
    return {
        "mode": mode,
        "sqs_url": (getattr(settings, "EDCH_SQS_DLQ_URL", "") or "").strip(),
        "alert_enabled": bool(getattr(settings, "EDCH_DLQ_ALERT_ENABLED", True)),
    }


def publish_to_dlq(
    envelope: DlqEnvelope,
    *,
    sqs: SqsSender | None = None,
) -> str | None:
    """
    Route a terminal failure to DLQ and emit ``edch.task.failed``.

    Returns SQS MessageId when sent, else None.
    """
    cfg = dlq_settings()
    body = json.dumps(asdict(envelope), default=str)
    message_id: str | None = None

    if cfg["mode"] == "sqs" and cfg["sqs_url"]:
        sender = sqs or Boto3SqsSender()
        response = sender.send_message(
            QueueUrl=cfg["sqs_url"],
            MessageBody=body,
            MessageAttributes={
                "TaskName": {"DataType": "String", "StringValue": envelope.task_name},
                "FailureClass": {
                    "DataType": "String",
                    "StringValue": envelope.failure_class,
                },
            },
        )
        message_id = str(response.get("MessageId") or "") or None

    logger.error(
        "EDCH task routed to DLQ",
        extra={
            "task_name": envelope.task_name,
            "task_id": envelope.task_id,
            "failure_class": envelope.failure_class,
            "error_type": envelope.error_type,
            "retries": envelope.retries,
            "tenant_id": envelope.tenant_id,
            "correlation_id": envelope.correlation_id,
            "dlq_mode": cfg["mode"],
            "sqs_message_id": message_id,
        },
    )

    if cfg["alert_enabled"]:
        emit_edch_event(
            EDCH_TASK_FAILED,
            tenant_id=envelope.tenant_id or "system",
            correlation_id=envelope.correlation_id,
            resource_type="EdchTask",
            resource_id=envelope.task_id,
            payload={
                "taskName": envelope.task_name,
                "failureClass": envelope.failure_class,
                "errorType": envelope.error_type,
                "errorMessage": envelope.error_message,
                "retries": envelope.retries,
                "dlqMode": cfg["mode"],
                "sqsMessageId": message_id,
                **envelope.context,
            },
        )
    return message_id


__all__ = [
    "DlqEnvelope",
    "build_dlq_envelope",
    "dlq_settings",
    "publish_to_dlq",
]
