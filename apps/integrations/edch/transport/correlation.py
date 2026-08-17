"""
WP-49 — correlate inbound EDCH payloads to outbound EdchCorrelation rows.

Idempotent: the same message_id (or payload hash) is stored once. Translators
in WP-46/47/48 read these rows; this module does not map to FHIR.
"""

from __future__ import annotations

import hashlib
import logging
from dataclasses import dataclass
from uuid import UUID
from xml.etree import ElementTree as ET

from django.db import transaction
from django.utils import timezone

from apps.integrations.edch.exceptions import EdchTransportError
from apps.integrations.edch.models import (
    EdchCorrelation,
    EdchCorrelationPurpose,
    EdchInboundMessage,
    EdchInboundSource,
)

logger = logging.getLogger(__name__)

_ROOT_PURPOSE = {
    "Eligibility.Enquiry": EdchCorrelationPurpose.ELIGIBILITY_ENQUIRY,
    "Eligibility.Response": EdchCorrelationPurpose.ELIGIBILITY_ENQUIRY,
    "Prior.Request": EdchCorrelationPurpose.PRIOR_REQUEST,
    "Prior.Authorization": EdchCorrelationPurpose.PRIOR_REQUEST,
    "Claim.Submission": EdchCorrelationPurpose.CLAIM_SUBMISSION,
    "Claim.Response": EdchCorrelationPurpose.CLAIM_SUBMISSION,
    "Remittance.Advice": "Remittance.Advice",
}

def extract_correlation_token(body: bytes) -> str | None:
    try:
        root = ET.fromstring(body)
    except ET.ParseError:
        return None
    for path in (
        "CorrelationID",
        "Header/CorrelationID",
        "Claim/ID",
        "Authorization/ID",
    ):
        value = (root.findtext(path) or "").strip()
        if value:
            return value
    return None


def _match_correlation(tenant_id: str, body: bytes) -> EdchCorrelation | None:
    token = extract_correlation_token(body)
    if not token:
        return None
    qs = EdchCorrelation.objects.filter(tenant_id=tenant_id)
    return (
        qs.filter(correlation_id=token).first()
        or qs.filter(ack_transaction_id=token).first()
        or qs.filter(case__case_ref=token).first()
    )


@dataclass(slots=True)
class InboundReceipt:
    message_id: str
    duplicate: bool
    matched_correlation_id: str | None
    purpose: str
    inbound_id: str
    byte_length: int

    def as_dict(self) -> dict:
        return {
            "message_id": self.message_id,
            "duplicate": self.duplicate,
            "matched_correlation_id": self.matched_correlation_id,
            "purpose": self.purpose,
            "inbound_id": self.inbound_id,
            "byte_length": self.byte_length,
        }


def payload_sha256(body: bytes) -> str:
    return hashlib.sha256(body).hexdigest()


def guess_purpose(body: bytes) -> str:
    try:
        root = ET.fromstring(body)
        tag = root.tag.split("}", 1)[-1]
        return str(_ROOT_PURPOSE.get(tag, tag or ""))
    except ET.ParseError:
        return ""


def extract_sender_id(body: bytes) -> str:
    try:
        root = ET.fromstring(body)
        return (root.findtext("Header/SenderID") or "").strip()
    except ET.ParseError:
        return ""


def ingest_inbound(
    body: bytes,
    *,
    tenant_id: str | UUID,
    source: str,
    message_id: str | None = None,
    sender_id: str | None = None,
) -> InboundReceipt:
    if not body:
        raise EdchTransportError("Inbound EDCH payload is empty.")
    tenant_key = str(tenant_id)
    digest = payload_sha256(body)
    msg_id = (message_id or "").strip() or digest
    purpose = guess_purpose(body)
    sender = (sender_id or "").strip() or extract_sender_id(body)

    with transaction.atomic():
        existing = EdchInboundMessage.objects.filter(
            tenant_id=tenant_key, message_id=msg_id
        ).first()
        if existing is None:
            existing = EdchInboundMessage.objects.filter(
                tenant_id=tenant_key, payload_sha256=digest
            ).first()
        if existing is not None:
            logger.info(
                "EDCH inbound duplicate suppressed",
                extra={
                    "tenant_id": tenant_key,
                    "message_id": msg_id,
                    "source": source,
                    "byte_length": existing.byte_length,
                },
            )
            return InboundReceipt(
                message_id=existing.message_id,
                duplicate=True,
                matched_correlation_id=existing.matched_correlation_id,
                purpose=existing.purpose,
                inbound_id=str(existing.id),
                byte_length=existing.byte_length,
            )

        correlation = _match_correlation(tenant_key, body)
        row = EdchInboundMessage.objects.create(
            tenant_id=tenant_key,
            message_id=msg_id,
            payload_sha256=digest,
            source=source
            if source in EdchInboundSource.values
            else EdchInboundSource.POLL,
            purpose=purpose,
            sender_id=sender,
            correlation=correlation,
            matched_correlation_id=(
                correlation.correlation_id if correlation is not None else None
            ),
            byte_length=len(body),
            body=body.decode("utf-8", errors="replace"),
            downloaded_at=timezone.now() if source == EdchInboundSource.POLL else None,
        )
    logger.info(
        "EDCH inbound stored",
        extra={
            "tenant_id": tenant_key,
            "message_id": msg_id,
            "source": source,
            "purpose": purpose,
            "matched": bool(correlation),
            "byte_length": len(body),
        },
    )
    return InboundReceipt(
        message_id=row.message_id,
        duplicate=False,
        matched_correlation_id=row.matched_correlation_id,
        purpose=row.purpose,
        inbound_id=str(row.id),
        byte_length=row.byte_length,
    )
