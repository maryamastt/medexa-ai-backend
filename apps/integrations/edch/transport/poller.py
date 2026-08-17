"""
WP-49 — poll GetNewTransactions / SearchTransactions and persist inbound files.

GetNew may return file ids without content; DownloadTransaction fetches the
payload, then SetTransactionDownloaded marks it. Per-transaction-type cadence
is confirm-with-EDCH. Remittance.Advice lookback default is 45 days.
"""

from __future__ import annotations

import base64
import logging
from dataclasses import dataclass
from datetime import date, timedelta
from uuid import UUID
from xml.etree import ElementTree as ET

from django.utils import timezone

from apps.accounts.models import Tenant
from apps.common.tenancy import set_tenant_context
from apps.integrations.edch.client_base import EdchClient
from apps.integrations.edch.conf import EdchSettings, get_edch_settings
from apps.integrations.edch.exceptions import EdchTransportError
from apps.integrations.edch.models import EdchInboundSource
from apps.integrations.edch.transport.correlation import InboundReceipt, ingest_inbound
from apps.integrations.edch.transport.soap_client import (
    download_transaction,
    get_new_transactions,
    search_transactions,
    set_transaction_downloaded,
)

logger = logging.getLogger(__name__)

_TXN_ROOTS = frozenset(
    {
        "claim.submission",
        "claim.response",
        "prior.request",
        "prior.authorization",
        "eligibility.enquiry",
        "eligibility.response",
        "remittance.advice",
        "remittanceadvice",
    }
)


@dataclass(frozen=True, slots=True)
class PolledFile:
    file_id: str
    xml_bytes: bytes
    needs_download: bool = False


def parse_poll_result(soap_body: bytes) -> list[PolledFile]:
    """
    Best-effort parse of GetNewTransactionsResult / SearchTransactionsResult.

    Supports fileId/fileContent pairs, Transaction[@ID] wrappers, id-only refs
    (caller must DownloadTransaction), and a single inner XML document.
    confirm-with-EDCH for the licensed mailbox schema.
    """
    if not soap_body:
        return []
    try:
        root = ET.fromstring(soap_body)
    except ET.ParseError:
        return [PolledFile(file_id=_fallback_id(soap_body), xml_bytes=soap_body)]

    files: list[PolledFile] = []
    for el in root.iter():
        tag = el.tag.split("}", 1)[-1].lower()
        if tag in {"file", "transaction"}:
            files.append(_polled_from_file_element(el))

    if files:
        return files

    result = None
    for el in root.iter():
        if el.tag.split("}", 1)[-1].lower().endswith("result") and (el.text or "").strip():
            result = el.text.strip()
            break
    if result:
        decoded = _decode_content(result)
        try:
            inner = ET.fromstring(decoded)
            if inner.tag.split("}", 1)[-1].lower() in {"files", "transactions"}:
                return parse_poll_result(decoded)
        except ET.ParseError:
            pass
        return [PolledFile(file_id=_fallback_id(decoded), xml_bytes=decoded)]
    return []


def _polled_from_file_element(el: ET.Element) -> PolledFile:
    file_id = (
        (el.get("ID") or el.get("id") or el.findtext("ID") or el.findtext("fileId") or "")
        .strip()
    )
    content = (
        el.findtext("fileContent")
        or el.findtext("FileContent")
        or el.findtext("xml")
        or el.findtext("XML")
        or ""
    ).strip()
    if content:
        xml_bytes = _decode_content(content)
        if not file_id:
            file_id = _fallback_id(xml_bytes)
        return PolledFile(file_id=file_id, xml_bytes=xml_bytes, needs_download=False)

    nested = _nested_transaction_xml(el)
    if nested:
        if not file_id:
            file_id = _fallback_id(nested)
        return PolledFile(file_id=file_id, xml_bytes=nested, needs_download=False)

    if file_id:
        return PolledFile(file_id=file_id, xml_bytes=b"", needs_download=True)

    xml_bytes = ET.tostring(el, encoding="utf-8")
    return PolledFile(file_id=_fallback_id(xml_bytes), xml_bytes=xml_bytes)


def _nested_transaction_xml(el: ET.Element) -> bytes | None:
    for child in list(el):
        tag = child.tag.split("}", 1)[-1].lower()
        if tag in _TXN_ROOTS:
            return ET.tostring(child, encoding="utf-8")
    return None


def _decode_content(text: str) -> bytes:
    stripped = text.strip()
    if stripped.startswith("<"):
        return stripped.encode("utf-8")
    try:
        return base64.b64decode(stripped, validate=True)
    except Exception:
        return stripped.encode("utf-8")


def _fallback_id(body: bytes) -> str:
    from apps.integrations.edch.transport.correlation import payload_sha256

    return payload_sha256(body)


def extract_downloaded_xml(soap_body: bytes, *, file_id: str = "") -> bytes:
    """Pull payload bytes from a DownloadTransaction SOAP response."""
    files = parse_poll_result(soap_body)
    if not files:
        return soap_body or b""
    if file_id:
        for polled in files:
            if polled.file_id == file_id and polled.xml_bytes and not polled.needs_download:
                return polled.xml_bytes
    for polled in files:
        if polled.xml_bytes and not polled.needs_download:
            return polled.xml_bytes
    return files[0].xml_bytes


def resolve_polled_xml(
    session,
    polled: PolledFile,
    *,
    http=None,
    cfg: EdchSettings | None = None,
) -> bytes:
    if not polled.needs_download and polled.xml_bytes:
        return polled.xml_bytes
    if not polled.file_id:
        raise EdchTransportError("EDCH poll returned a file without ID or content.")
    settings = cfg or get_edch_settings()
    response = download_transaction(
        session, polled.file_id, http=http, edch_settings=settings
    )
    if response.status >= 400:
        raise EdchTransportError(f"EDCH DownloadTransaction HTTP {response.status}.")
    xml_bytes = extract_downloaded_xml(response.body, file_id=polled.file_id)
    if not xml_bytes:
        raise EdchTransportError("EDCH DownloadTransaction returned empty payload.")
    return xml_bytes


def _ingest_polled_files(
    session,
    soap_body: bytes,
    *,
    http=None,
    cfg: EdchSettings | None = None,
    mark_downloaded: bool = True,
    source: str = EdchInboundSource.POLL,
) -> list[InboundReceipt]:
    settings = cfg or get_edch_settings()
    receipts: list[InboundReceipt] = []
    for polled in parse_poll_result(soap_body):
        xml_bytes = resolve_polled_xml(session, polled, http=http, cfg=settings)
        receipt = ingest_inbound(
            xml_bytes,
            tenant_id=session.tenant_id,
            source=source,
            message_id=polled.file_id,
            sender_id=session.sender_id,
        )
        receipts.append(receipt)
        if mark_downloaded and not receipt.duplicate:
            try:
                set_transaction_downloaded(
                    session, polled.file_id, http=http, edch_settings=settings
                )
            except EdchTransportError:
                logger.warning(
                    "EDCH SetTransactionDownloaded failed",
                    extra={"tenant_id": session.tenant_id, "message_id": polled.file_id},
                )
    return receipts


def poll_new_transactions(
    tenant_id: str | UUID,
    *,
    client: EdchClient | None = None,
    http=None,
    mark_downloaded: bool = True,
) -> list[InboundReceipt]:
    cfg = get_edch_settings()
    if cfg.inbound_mode == "webhook":
        return []
    edch = client or EdchClient()
    session = edch.get_session(tenant_id)
    set_tenant_context(session.tenant_id)
    response = get_new_transactions(session, http=http, edch_settings=edch.settings)
    if response.status >= 400:
        raise EdchTransportError(f"EDCH GetNewTransactions HTTP {response.status}.")
    return _ingest_polled_files(
        session,
        response.body,
        http=http,
        cfg=edch.settings,
        mark_downloaded=mark_downloaded,
    )


def search_transactions_and_ingest(
    tenant_id: str | UUID,
    *,
    from_date: date | None = None,
    to_date: date | None = None,
    transaction_id: str = "",
    transaction_type: str = "",
    client: EdchClient | None = None,
    http=None,
    mark_downloaded: bool = True,
) -> list[InboundReceipt]:
    edch = client or EdchClient()
    session = edch.get_session(tenant_id)
    set_tenant_context(session.tenant_id)
    response = search_transactions(
        session,
        from_date=from_date,
        to_date=to_date,
        transaction_id=transaction_id,
        transaction_type=transaction_type,
        http=http,
        edch_settings=edch.settings,
    )
    if response.status >= 400:
        raise EdchTransportError(f"EDCH SearchTransactions HTTP {response.status}.")
    return _ingest_polled_files(
        session,
        response.body,
        http=http,
        cfg=edch.settings,
        mark_downloaded=mark_downloaded,
    )


def search_remittances_lookback(
    tenant_id: str | UUID,
    *,
    lookback_days: int | None = None,
    client: EdchClient | None = None,
    http=None,
    mark_downloaded: bool = True,
) -> list[InboundReceipt]:
    cfg = get_edch_settings()
    days = lookback_days if lookback_days is not None else cfg.ra_poll_lookback_days
    to_date = timezone.localdate()
    from_date = to_date - timedelta(days=max(0, int(days)))
    return search_transactions_and_ingest(
        tenant_id,
        from_date=from_date,
        to_date=to_date,
        transaction_type="Remittance.Advice",
        client=client,
        http=http,
        mark_downloaded=mark_downloaded,
    )


def poll_all_facilities(*, http=None) -> int:
    """Scheduled entry: poll every tenant with a provisioned SenderID."""
    count = 0
    qs = Tenant.objects.exclude(facility_license__isnull=True).exclude(facility_license="")
    for tenant in qs.iterator():
        try:
            receipts = poll_new_transactions(tenant.id, http=http)
            count += len(receipts)
        except Exception:
            logger.warning(
                "EDCH poll failed",
                extra={"tenant_id": str(tenant.id), "sender_id": tenant.facility_license},
            )
    return count


def search_remittances_all_facilities(*, http=None, lookback_days: int | None = None) -> int:
    """Beat entry: 45-day Remittance.Advice SearchTransactions per facility."""
    count = 0
    qs = Tenant.objects.exclude(facility_license__isnull=True).exclude(facility_license="")
    for tenant in qs.iterator():
        try:
            receipts = search_remittances_lookback(
                tenant.id, lookback_days=lookback_days, http=http
            )
            count += len(receipts)
        except Exception:
            logger.warning(
                "EDCH remittance search failed",
                extra={"tenant_id": str(tenant.id), "sender_id": tenant.facility_license},
            )
    return count
