"""
WP-49 — inbound webhook (HMAC-verified).

EDCH/DHPO may push instead of (or as well as) poll. Signature is HMAC-SHA256
of the raw body; the secret is never logged. Duplicate message ids are
suppressed by the correlation store.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
from typing import Any

from django.conf import settings

from apps.accounts.models import Tenant
from apps.common.tenancy import set_tenant_context
from apps.integrations.edch.conf import get_edch_settings
from apps.integrations.edch.exceptions import EdchWebhookAuthError
from apps.integrations.edch.models import EdchInboundSource
from apps.integrations.edch.sender import resolve_sender_id
from apps.integrations.edch.transport.correlation import InboundReceipt, ingest_inbound

logger = logging.getLogger(__name__)


def webhook_secret() -> str:
    return (getattr(settings, "EDCH_WEBHOOK_HMAC_SECRET", "") or "").strip()


def verify_webhook_signature(body: bytes, header_value: str | None) -> None:
    secret = webhook_secret()
    if not secret:
        raise EdchWebhookAuthError("EDCH webhook is not configured.")
    provided = (header_value or "").strip()
    if provided.lower().startswith("sha256="):
        provided = provided.split("=", 1)[1].strip()
    expected = hmac.new(secret.encode("utf-8"), body, hashlib.sha256).hexdigest()
    if not provided or not hmac.compare_digest(provided, expected):
        raise EdchWebhookAuthError("EDCH webhook signature is invalid.")


def resolve_webhook_tenant(
    *,
    tenant_id: str | None,
    sender_id: str | None,
    body: bytes,
) -> Tenant:
    if tenant_id:
        try:
            return Tenant.objects.get(pk=tenant_id)
        except (Tenant.DoesNotExist, ValueError) as exc:
            raise EdchWebhookAuthError("Unknown tenant on EDCH webhook.") from exc
    sender = (sender_id or "").strip()
    if not sender:
        from apps.integrations.edch.transport.correlation import extract_sender_id

        sender = extract_sender_id(body)
    if not sender:
        raise EdchWebhookAuthError("EDCH webhook is missing SenderID / tenant.")
    tenant = Tenant.objects.filter(facility_license=sender).first()
    if tenant is None:
        raise EdchWebhookAuthError("No tenant matches webhook SenderID.")
    # Confirm the license still resolves (ECL-VR-052/056).
    if resolve_sender_id(tenant.id) != sender:
        raise EdchWebhookAuthError("Webhook SenderID does not match facility license.")
    return tenant


def handle_webhook(
    body: bytes,
    *,
    signature: str | None,
    tenant_id: str | None = None,
    sender_id: str | None = None,
    message_id: str | None = None,
) -> InboundReceipt:
    cfg = get_edch_settings()
    if cfg.inbound_mode == "poll":
        raise EdchWebhookAuthError("EDCH inbound mode does not accept webhooks.")
    if len(body) > cfg.webhook_max_bytes:
        raise EdchWebhookAuthError("EDCH webhook exceeds size limit.")
    verify_webhook_signature(body, signature)
    tenant = resolve_webhook_tenant(
        tenant_id=tenant_id, sender_id=sender_id, body=body
    )
    set_tenant_context(tenant.id)
    receipt = ingest_inbound(
        body,
        tenant_id=tenant.id,
        source=EdchInboundSource.WEBHOOK,
        message_id=message_id,
        sender_id=sender_id or tenant.facility_license,
    )
    logger.info(
        "EDCH webhook accepted",
        extra={
            "tenant_id": str(tenant.id),
            "sender_id": tenant.facility_license,
            "message_id": receipt.message_id,
            "duplicate": receipt.duplicate,
            "byte_length": receipt.byte_length,
        },
    )
    return receipt


def handle_webhook_request(request: Any) -> InboundReceipt:
    body = request.body or b""
    headers = request.headers
    return handle_webhook(
        body,
        signature=headers.get("X-EDCH-Signature") or headers.get("X-Hub-Signature-256"),
        tenant_id=headers.get("X-Medexa-Tenant-ID"),
        sender_id=headers.get("X-Medexa-Sender-ID") or headers.get("X-EDCH-Sender-ID"),
        message_id=headers.get("X-EDCH-Message-Id") or headers.get("X-EDCH-Message-ID"),
    )
