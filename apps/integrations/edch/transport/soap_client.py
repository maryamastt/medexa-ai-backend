"""
WP-49 — EDCH/DHPO SOAP transport.

Operations: UploadTransaction, GetNewTransactions, SearchTransactions,
DownloadTransaction, SetTransactionDownloaded.

Uses an injectable HTTP POST so tests never open a network socket. The SOAP
envelope holds facility credentials; it is never logged. Official action URIs
are confirm-with-EDCH (defaults match the public eClaimLink namespace).
"""

from __future__ import annotations

import logging
import re
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any, Protocol
from uuid import UUID
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape

from django.db import transaction
from django.utils import timezone

from apps.common.tenancy import set_tenant_context

from apps.integrations.edch.auth import EdchSession
from apps.integrations.edch.client_base import EdchClient
from apps.integrations.edch.conf import EdchSettings, get_edch_settings
from apps.integrations.edch.exceptions import EdchTransportError
from apps.integrations.edch.models import (
    EdchCorrelation,
    EdchCorrelationPurpose,
    EdchCorrelationStatus,
)

logger = logging.getLogger(__name__)

_SOAP_ENV = "http://schemas.xmlsoap.org/soap/envelope/"
_PWD_RE = re.compile(r"(<(?:[\w]+:)?pwd>)(.*?)(</(?:[\w]+:)?pwd>)", re.IGNORECASE | re.DOTALL)
_LOGIN_RE = re.compile(
    r"(<(?:[\w]+:)?login>)(.*?)(</(?:[\w]+:)?login>)", re.IGNORECASE | re.DOTALL
)
_FAULT_RE = re.compile(r"Fault", re.IGNORECASE)
_TXN_ID_RE = re.compile(
    r"<(?:[\w]+:)?(?:FileID|TransactionID|ID)>([^<]+)</", re.IGNORECASE
)


@dataclass(frozen=True, slots=True)
class HttpResponse:
    status: int
    body: bytes


class SoapHttp(Protocol):
    def post(
        self,
        url: str,
        *,
        body: bytes,
        headers: dict[str, str],
        timeout: tuple[float, float],
    ) -> HttpResponse: ...


class UrlLibSoapHttp:
    def post(
        self,
        url: str,
        *,
        body: bytes,
        headers: dict[str, str],
        timeout: tuple[float, float],
    ) -> HttpResponse:
        request = urllib.request.Request(url, data=body, headers=headers, method="POST")
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                status = getattr(response, "status", None) or response.getcode()
                return HttpResponse(status=int(status), body=response.read() or b"")
        except urllib.error.HTTPError as exc:
            raise EdchTransportError(f"EDCH SOAP HTTP {exc.code}.") from None
        except EdchTransportError:
            raise
        except Exception:
            logger.warning("EDCH SOAP POST failed", extra={"url": url})
            raise EdchTransportError("EDCH SOAP request failed.") from None


@dataclass(frozen=True, slots=True)
class TransportAck:
    ok: bool
    transaction_id: str | None
    operation: str
    http_status: int
    error_code: str | None = None

    def __repr__(self) -> str:
        return (
            f"TransportAck(ok={self.ok}, operation={self.operation!r}, "
            f"transaction_id={self.transaction_id!r}, http_status={self.http_status}, "
            f"error_code={self.error_code!r})"
        )


def redact_soap(text: str) -> str:
    """Strip login/password element bodies so SOAP XML is safe to inspect in tests."""
    redacted = _PWD_RE.sub(r"\1***\3", text)
    return _LOGIN_RE.sub(r"\1***\3", redacted)


def _envelope(*, namespace: str, operation: str, inner: str) -> bytes:
    ns = namespace.rstrip("/") + "/"
    return (
        '<?xml version="1.0" encoding="utf-8"?>'
        f'<soap:Envelope xmlns:soap="{_SOAP_ENV}" xmlns:tem="{escape(ns)}">'
        "<soap:Body>"
        f"<tem:{operation}>{inner}</tem:{operation}>"
        "</soap:Body></soap:Envelope>"
    ).encode("utf-8")


def _post(
    session: EdchSession,
    *,
    action: str,
    operation: str,
    inner: str,
    http: SoapHttp | None,
    cfg: EdchSettings,
) -> HttpResponse:
    transport = http or UrlLibSoapHttp()
    body = _envelope(namespace=cfg.soap_namespace, operation=operation, inner=inner)
    headers = {
        "Content-Type": "text/xml; charset=utf-8",
        "SOAPAction": f'"{action}"',
        "X-Medexa-Sender-ID": session.sender_id,
        "X-Medexa-EDCH-Environment": session.environment,
        "X-Medexa-Tenant-ID": session.tenant_id,
    }
    timeout = (cfg.connect_timeout_seconds, cfg.read_timeout_seconds)
    logger.info(
        "EDCH SOAP call",
        extra={
            "tenant_id": session.tenant_id,
            "sender_id": session.sender_id,
            "operation": operation,
            "bytes": len(body),
        },
    )
    return transport.post(
        cfg.soap_endpoint(), body=body, headers=headers, timeout=timeout
    )


def _parse_ack(response: HttpResponse, *, operation: str) -> TransportAck:
    text = response.body.decode("utf-8", errors="replace")
    if response.status >= 400 or _FAULT_RE.search(text):
        return TransportAck(
            ok=False,
            transaction_id=None,
            operation=operation,
            http_status=response.status,
            error_code="soap_fault" if _FAULT_RE.search(text) else f"http_{response.status}",
        )
    match = _TXN_ID_RE.search(text)
    txn_id = match.group(1).strip() if match else None
    lowered = text.lower()
    if any(token in lowered for token in ("<error", "false</", ">error<", "invalid login")):
        return TransportAck(
            ok=False,
            transaction_id=txn_id,
            operation=operation,
            http_status=response.status,
            error_code="remote_error",
        )
    return TransportAck(
        ok=True,
        transaction_id=txn_id,
        operation=operation,
        http_status=response.status,
    )


def _auth_inner(session: EdchSession, extra: str = "") -> str:
    creds = session.credentials
    return (
        f"<tem:login>{escape(creds.username)}</tem:login>"
        f"<tem:pwd>{escape(creds.password)}</tem:pwd>"
        f"{extra}"
    )


def upload_transaction(
    session: EdchSession,
    xml_bytes: bytes,
    *,
    http: SoapHttp | None = None,
    edch_settings: EdchSettings | None = None,
) -> TransportAck:
    if not xml_bytes:
        raise EdchTransportError("Cannot upload an empty EDCH payload.")
    cfg = edch_settings or get_edch_settings()
    extra = f"<tem:xmlFile>{escape(xml_bytes.decode('utf-8'))}</tem:xmlFile>"
    response = _post(
        session,
        action=cfg.soap_action_upload,
        operation="UploadTransaction",
        inner=_auth_inner(session, extra),
        http=http,
        cfg=cfg,
    )
    ack = _parse_ack(response, operation="UploadTransaction")
    if not ack.ok:
        raise EdchTransportError(
            f"EDCH UploadTransaction failed ({ack.error_code or 'unknown'})."
        )
    return ack


def get_new_transactions(
    session: EdchSession,
    *,
    http: SoapHttp | None = None,
    edch_settings: EdchSettings | None = None,
) -> HttpResponse:
    cfg = edch_settings or get_edch_settings()
    return _post(
        session,
        action=cfg.soap_action_get_new,
        operation="GetNewTransactions",
        inner=_auth_inner(session),
        http=http,
        cfg=cfg,
    )


def set_transaction_downloaded(
    session: EdchSession,
    file_id: str,
    *,
    http: SoapHttp | None = None,
    edch_settings: EdchSettings | None = None,
) -> TransportAck:
    cfg = edch_settings or get_edch_settings()
    extra = f"<tem:fileId>{escape(file_id)}</tem:fileId>"
    response = _post(
        session,
        action=cfg.soap_action_set_downloaded,
        operation="SetTransactionDownloaded",
        inner=_auth_inner(session, extra),
        http=http,
        cfg=cfg,
    )
    return _parse_ack(response, operation="SetTransactionDownloaded")


def _fmt_soap_date(value: Any) -> str:
    if hasattr(value, "strftime"):
        return value.strftime("%Y-%m-%d")
    return str(value)


def search_transactions(
    session: EdchSession,
    *,
    from_date: Any = None,
    to_date: Any = None,
    transaction_id: str = "",
    transaction_type: str = "",
    http: SoapHttp | None = None,
    edch_settings: EdchSettings | None = None,
) -> HttpResponse:
    """SearchTransactions — date/type filters are confirm-with-EDCH."""
    cfg = edch_settings or get_edch_settings()
    extra = ""
    if from_date is not None:
        extra += f"<tem:fromDate>{escape(_fmt_soap_date(from_date))}</tem:fromDate>"
    if to_date is not None:
        extra += f"<tem:toDate>{escape(_fmt_soap_date(to_date))}</tem:toDate>"
    if transaction_id:
        extra += f"<tem:transactionId>{escape(transaction_id)}</tem:transactionId>"
    if transaction_type:
        extra += (
            f"<tem:transactionType>{escape(transaction_type)}</tem:transactionType>"
        )
    return _post(
        session,
        action=cfg.soap_action_search,
        operation="SearchTransactions",
        inner=_auth_inner(session, extra),
        http=http,
        cfg=cfg,
    )


def download_transaction(
    session: EdchSession,
    file_id: str,
    *,
    http: SoapHttp | None = None,
    edch_settings: EdchSettings | None = None,
) -> HttpResponse:
    """DownloadTransaction — retrieve payload for a GetNew/Search file id."""
    if not (file_id or "").strip():
        raise EdchTransportError("DownloadTransaction requires a file id.")
    cfg = edch_settings or get_edch_settings()
    extra = f"<tem:fileId>{escape(file_id.strip())}</tem:fileId>"
    return _post(
        session,
        action=cfg.soap_action_download,
        operation="DownloadTransaction",
        inner=_auth_inner(session, extra),
        http=http,
        cfg=cfg,
    )


def enquiry_payload_to_xml(payload: dict[str, Any]) -> bytes:
    """Project the WP-43 dict onto a single XML document for UploadTransaction."""
    root = ET.Element("Eligibility.Enquiry")

    def _walk(parent: ET.Element, value: Any) -> None:
        if isinstance(value, dict):
            for key, child in value.items():
                node = ET.SubElement(parent, str(key))
                _walk(node, child)
        elif isinstance(value, list):
            for item in value:
                node = ET.SubElement(parent, "Item")
                _walk(node, item)
        elif value is None:
            parent.text = ""
        else:
            parent.text = str(value)

    _walk(root, payload)
    return ET.tostring(root, encoding="utf-8", xml_declaration=True)


class SoapEligibilityTransport:
    """WP-43 EligibilityTransport backed by UploadTransaction."""

    def __init__(self, http: SoapHttp | None = None):
        self._http = http

    def send_eligibility(self, session: EdchSession, payload: dict[str, Any]) -> TransportAck:
        xml_bytes = enquiry_payload_to_xml(payload)
        return upload_transaction(session, xml_bytes, http=self._http)


def dispatch_xml(
    xml_bytes: bytes,
    *,
    tenant_id: str | UUID,
    purpose: str = EdchCorrelationPurpose.CLAIM_SUBMISSION,
    correlation_id: str | None = None,
    case_id: str | UUID | None = None,
    receiver_id: str = "",
    payer_id: str = "",
    client: EdchClient | None = None,
    http: SoapHttp | None = None,
    sign: bool = True,
    skip_brvr: bool = False,
) -> TransportAck:
    """
    BRVR-gate, optionally PKI-sign, UploadTransaction, stamp the correlation.

    Pass ``sign=False`` / ``skip_brvr=True`` only for transport-unit tests that
    exercise SOAP without a full Claim.Submission.
    """
    import uuid
    from xml.etree import ElementTree as ET

    from apps.integrations.edch.brvr.gate import require_brvr_pass
    from apps.integrations.edch.signing.pki import sign_xml

    if not skip_brvr:
        require_brvr_pass(xml_bytes, transaction_type=purpose or None)

    if sign:
        root = ET.fromstring(xml_bytes)
        if root.find("DigitalSignature") is None:
            signed = sign_xml(xml_bytes, tenant_id=tenant_id, skip_brvr=True)
            xml_bytes = signed.xml_bytes

    edch = client or EdchClient()
    session = edch.get_session(tenant_id)
    set_tenant_context(session.tenant_id)
    ack = upload_transaction(session, xml_bytes, http=http, edch_settings=edch.settings)
    corr_id = correlation_id or str(uuid.uuid4())
    now = timezone.now()
    with transaction.atomic():
        row, created = EdchCorrelation.objects.get_or_create(
            tenant_id=str(tenant_id),
            correlation_id=corr_id,
            defaults={
                "purpose": purpose,
                "status": EdchCorrelationStatus.AWAITING_RESPONSE,
                "sender_id": session.sender_id,
                "receiver_id": receiver_id,
                "payer_id": payer_id,
                "case_id": case_id,
                "dispatched_at": now,
                "ack_transaction_id": ack.transaction_id,
                "transport_operation": ack.operation,
            },
        )
        if not created:
            row.status = EdchCorrelationStatus.AWAITING_RESPONSE
            row.dispatched_at = row.dispatched_at or now
            row.ack_transaction_id = ack.transaction_id
            row.transport_operation = ack.operation
            row.failure_reason = None
            row.save(
                update_fields=[
                    "status",
                    "dispatched_at",
                    "ack_transaction_id",
                    "transport_operation",
                    "failure_reason",
                    "updated_at",
                ]
            )
    return ack
