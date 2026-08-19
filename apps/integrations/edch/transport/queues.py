"""
WP-49 — per-purpose outbound queues (submission, status-poll, remittance, appeal-gen).

Default backend is Celery routing (SQS stand-in). When
``EDCH_OUTBOUND_QUEUE_MODE=sqs`` and a queue URL is configured, messages go to
SQS via boto3. ``inline`` uploads immediately (tests).
"""

from __future__ import annotations

import base64
import json
import logging
from dataclasses import dataclass
from typing import Any, Protocol
from uuid import UUID

from apps.integrations.edch.conf import get_edch_settings
from apps.integrations.edch.exceptions import EdchConfigurationError
from apps.integrations.edch.models import EdchCorrelationPurpose
from apps.integrations.edch.transport.soap_client import TransportAck

logger = logging.getLogger(__name__)

QUEUE_SUBMISSION = "submission"
QUEUE_STATUS_POLL = "status-poll"
QUEUE_REMITTANCE = "remittance"
QUEUE_APPEAL_GEN = "appeal-gen"

_PURPOSE_TO_QUEUE = {
    EdchCorrelationPurpose.CLAIM_SUBMISSION: QUEUE_SUBMISSION,
    EdchCorrelationPurpose.PRIOR_REQUEST: QUEUE_SUBMISSION,
    EdchCorrelationPurpose.ELIGIBILITY_ENQUIRY: QUEUE_STATUS_POLL,
    "Claim.Submission": QUEUE_SUBMISSION,
    "Prior.Request": QUEUE_SUBMISSION,
    "Eligibility.Enquiry": QUEUE_STATUS_POLL,
    "Remittance.Advice": QUEUE_REMITTANCE,
    "appeal": QUEUE_APPEAL_GEN,
    "appeal-gen": QUEUE_APPEAL_GEN,
    "poll": QUEUE_STATUS_POLL,
}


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
                "boto3 is required for EDCH_OUTBOUND_QUEUE_MODE=sqs."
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


@dataclass(frozen=True, slots=True)
class QueueReceipt:
    queued: bool
    queue: str
    mode: str
    ack: TransportAck | None = None
    message_id: str | None = None

    def __repr__(self) -> str:
        return (
            f"QueueReceipt(queued={self.queued}, queue={self.queue!r}, "
            f"mode={self.mode!r}, message_id={self.message_id!r})"
        )


def queue_purpose_for(transaction_purpose: str) -> str:
    return _PURPOSE_TO_QUEUE.get(transaction_purpose, QUEUE_SUBMISSION)


def celery_queue_name(queue_purpose: str) -> str:
    return f"edch.{queue_purpose}"


def enqueue_outbound(
    xml_bytes: bytes,
    *,
    tenant_id: str | UUID,
    purpose: str = EdchCorrelationPurpose.CLAIM_SUBMISSION,
    correlation_id: str | None = None,
    case_id: str | UUID | None = None,
    receiver_id: str = "",
    payer_id: str = "",
    sign: bool = True,
    skip_brvr: bool = False,
    sqs: SqsSender | None = None,
    http=None,
    client=None,
) -> QueueReceipt:
    """
    Place a signed-ready XML payload on the purpose queue, or dispatch inline.

    Does not log XML (may contain MemberID).
    """
    if not xml_bytes:
        raise EdchConfigurationError("Cannot enqueue an empty EDCH payload.")
    cfg = get_edch_settings()
    purpose_value = str(purpose)
    queue_purpose = queue_purpose_for(purpose_value)
    mode = cfg.outbound_queue_mode

    if mode == "inline":
        from apps.integrations.edch.transport.soap_client import dispatch_xml

        ack = dispatch_xml(
            xml_bytes,
            tenant_id=tenant_id,
            purpose=purpose,
            correlation_id=correlation_id,
            case_id=case_id,
            receiver_id=receiver_id,
            payer_id=payer_id,
            client=client,
            http=http,
            sign=sign,
            skip_brvr=skip_brvr,
        )
        return QueueReceipt(queued=False, queue=queue_purpose, mode=mode, ack=ack)

    if mode == "sqs":
        url = cfg.sqs_url_for(queue_purpose)
        if not url:
            raise EdchConfigurationError(
                f"EDCH_OUTBOUND_QUEUE_MODE=sqs requires a URL for {queue_purpose!r}."
            )
        sender = sqs or Boto3SqsSender(region=cfg.aws_region)
        body = json.dumps(
            {
                "tenant_id": str(tenant_id),
                "purpose": purpose_value,
                "correlation_id": correlation_id,
                "case_id": str(case_id) if case_id else None,
                "receiver_id": receiver_id,
                "payer_id": payer_id,
                "sign": sign,
                "skip_brvr": skip_brvr,
                "xml_b64": base64.b64encode(xml_bytes).decode("ascii"),
            }
        )
        response = sender.send_message(
            QueueUrl=url,
            MessageBody=body,
            MessageAttributes={
                "Purpose": {"DataType": "String", "StringValue": purpose_value},
                "TenantId": {"DataType": "String", "StringValue": str(tenant_id)},
                "Queue": {"DataType": "String", "StringValue": queue_purpose},
            },
        )
        message_id = str(response.get("MessageId") or "")
        logger.info(
            "EDCH outbound enqueued to SQS",
            extra={
                "tenant_id": str(tenant_id),
                "purpose": purpose_value,
                "queue": queue_purpose,
                "message_id": message_id,
            },
        )
        return QueueReceipt(
            queued=True, queue=queue_purpose, mode=mode, message_id=message_id or None
        )

    from apps.integrations.tasks import dispatch_outbound_task

    dispatch_outbound_task.apply_async(
        kwargs={
            "tenant_id": str(tenant_id),
            "purpose": purpose_value,
            "xml_b64": base64.b64encode(xml_bytes).decode("ascii"),
            "correlation_id": correlation_id,
            "case_id": str(case_id) if case_id else None,
            "receiver_id": receiver_id,
            "payer_id": payer_id,
            "sign": sign,
            "skip_brvr": skip_brvr,
        },
        queue=celery_queue_name(queue_purpose),
    )
    logger.info(
        "EDCH outbound enqueued to Celery",
        extra={
            "tenant_id": str(tenant_id),
            "purpose": purpose_value,
            "queue": queue_purpose,
        },
    )
    return QueueReceipt(queued=True, queue=queue_purpose, mode="celery")
