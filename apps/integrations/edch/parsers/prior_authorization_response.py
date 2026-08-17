"""WP-47 — parse Prior.Authorization / pre-auth Claim.Response without PHI in logs."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any
from xml.etree import ElementTree as ET

from django.utils.dateparse import parse_datetime

from apps.integrations.edch.exceptions import EdchInboundError


@dataclass(slots=True)
class ParsedActivityDecision:
    activity_id: str
    code: str = ""
    result: str = ""
    denial_code: str = ""
    approved_amount_aed: Decimal | None = None
    prior_authorization_id: str = ""


@dataclass(slots=True)
class ParsedPriorAuthorization:
    correlation_id: str | None
    sender_id: str
    receiver_id: str
    payer_id: str
    authorization_id: str
    result: str
    denial_codes: list[str]
    activities: list[ParsedActivityDecision]
    missing_documents: list[str]
    start: date | None
    end: date | None
    expires_at: datetime | None
    technical_errors: list[str]
    error_flag: bool | None
    ack_status: str
    timeout: bool
    residual: dict[str, Any] = field(default_factory=dict)

    def __repr__(self) -> str:
        return (
            f"ParsedPriorAuthorization(correlation_id={self.correlation_id!r}, "
            f"authorization_id={self.authorization_id!r}, result={self.result!r}, "
            f"activities={len(self.activities)}, denial_codes={len(self.denial_codes)}, "
            f"technical_errors={len(self.technical_errors)}, timeout={self.timeout})"
        )


_KNOWN_KEYS = frozenset(
    {
        "Header",
        "CorrelationID",
        "Authorization",
        "Claim",
        "ClaimResponse",
        "Ack",
        "Acknowledgement",
        "SenderID",
        "ReceiverID",
        "PayerID",
        "ID",
        "IDPayer",
        "Result",
        "Status",
        "Decision",
        "DenialCode",
        "Activity",
        "Start",
        "End",
        "DateOrdered",
        "Limit",
        "Error",
        "ErrorMessage",
        "ErrorCode",
        "ValidationError",
        "RequestedDocument",
        "MissingDocument",
        "Comment",
        "MemberID",
        "EmiratesIDNumber",
        "PriorAuthorizationID",
        "TransactionID",
        "FileID",
    }
)

_TIMEOUT_TOKENS = frozenset({"timeout", "timedout", "timed_out", "504", "503"})


def parse_prior_authorization_response(
    body: bytes | str | dict[str, Any],
) -> ParsedPriorAuthorization:
    if isinstance(body, dict):
        data = body
    else:
        raw = body.encode("utf-8") if isinstance(body, str) else body
        if not raw or not raw.strip():
            raise EdchInboundError("Prior authorization response payload is empty.")
        stripped = raw.lstrip()
        if stripped.startswith(b"{") or stripped.startswith(b"["):
            try:
                data = json.loads(stripped.decode("utf-8"))
            except json.JSONDecodeError as exc:
                raise EdchInboundError(
                    "Prior authorization response JSON is invalid."
                ) from exc
        else:
            data = _xml_to_dict(stripped)
    if not isinstance(data, dict):
        raise EdchInboundError("Prior authorization response must be an object.")
    return _from_dict(data)


def _xml_to_dict(raw: bytes) -> dict[str, Any]:
    try:
        root = ET.fromstring(raw)
    except ET.ParseError as exc:
        raise EdchInboundError("Prior authorization response XML is invalid.") from exc
    return {root.tag.split("}", 1)[-1]: _element_to_value(root)}


def _element_to_value(el: ET.Element) -> Any:
    children = list(el)
    if not children:
        return (el.text or "").strip()
    grouped: dict[str, Any] = {}
    for child in children:
        tag = child.tag.split("}", 1)[-1]
        value = _element_to_value(child)
        if tag in grouped:
            existing = grouped[tag]
            if not isinstance(existing, list):
                grouped[tag] = [existing, value]
            else:
                existing.append(value)
        else:
            grouped[tag] = value
    return grouped


def _as_list(value: Any) -> list[Any]:
    if value in (None, ""):
        return []
    if isinstance(value, list):
        return value
    return [value]


def _text(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, dict):
        return str(value.get("#text") or value.get("text") or "").strip()
    return str(value).strip()


def _bool(value: Any) -> bool | None:
    text = _text(value).lower()
    if text in {"true", "yes", "1", "y"}:
        return True
    if text in {"false", "no", "0", "n"}:
        return False
    return None


def _date(value: Any) -> date | None:
    text = _text(value)
    if not text:
        return None
    for fmt, slice_n in (("%Y-%m-%d", 10), ("%d/%m/%Y", 10), ("%Y%m%d", 8)):
        try:
            return datetime.strptime(text[:slice_n], fmt).date()
        except ValueError:
            continue
    return None


def _datetime(value: Any) -> datetime | None:
    text = _text(value)
    if not text:
        return None
    parsed = parse_datetime(text)
    if parsed is not None:
        return parsed
    day = _date(value)
    if day is None:
        return None
    return datetime(day.year, day.month, day.day)


def _money(value: Any) -> Decimal | None:
    text = _text(value).replace(",", "")
    if not text:
        return None
    try:
        return Decimal(text)
    except InvalidOperation:
        return None


def _unwrap(data: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    for key in (
        "Prior.Authorization",
        "Claim.Response",
        "ClaimResponse",
        "Ack",
        "Acknowledgement",
        "UploadTransactionResult",
    ):
        if key in data and isinstance(data[key], dict):
            root = data[key]
            body = (
                root.get("Authorization")
                or root.get("Claim")
                or root.get("ClaimResponse")
                or root
            )
            return root, body if isinstance(body, dict) else root
    if isinstance(data.get("Authorization"), dict):
        return data, data["Authorization"]
    return data, data


def _activities(body: dict[str, Any]) -> list[ParsedActivityDecision]:
    rows: list[ParsedActivityDecision] = []
    for item in _as_list(body.get("Activity")):
        if not isinstance(item, dict):
            continue
        rows.append(
            ParsedActivityDecision(
                activity_id=_text(item.get("ID") or item.get("ActivityID")),
                code=_text(item.get("Code")),
                result=_text(item.get("Result") or item.get("Decision") or item.get("Status")),
                denial_code=_text(item.get("DenialCode")),
                approved_amount_aed=_money(
                    item.get("ApprovedAmount") or item.get("Net") or item.get("PaymentAmount")
                ),
                prior_authorization_id=_text(
                    item.get("PriorAuthorizationID") or item.get("IDPayer")
                ),
            )
        )
    return [r for r in rows if r.activity_id or r.code or r.result or r.denial_code]


def _denial_codes(body: dict[str, Any], activities: list[ParsedActivityDecision]) -> list[str]:
    found: list[str] = []
    header = _text(body.get("DenialCode"))
    if header:
        found.append(header)
    for extra in _as_list(body.get("DenialCodes")):
        text = _text(extra)
        if text:
            found.append(text)
    for activity in activities:
        if activity.denial_code:
            found.append(activity.denial_code)
    unique: list[str] = []
    for code in found:
        if code not in unique:
            unique.append(code)
    return unique


def _missing_docs(body: dict[str, Any]) -> list[str]:
    labels: list[str] = []
    for key in ("RequestedDocument", "MissingDocument", "RequiredDocument"):
        for item in _as_list(body.get(key)):
            text = _text(item)
            if text and text not in labels:
                labels.append(text)
    return labels


def _technical_errors(root: dict[str, Any], body: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    for source in (root, body):
        for key in ("ErrorMessage", "ErrorCode", "ValidationError", "Error"):
            for item in _as_list(source.get(key)):
                text = _text(item)
                if not text:
                    continue
                if text.lower() in {"true", "false", "yes", "no", "0", "1"}:
                    continue
                if text not in errors:
                    errors.append(text)
    blob = " ".join(errors).upper()
    if "ECL-VR" in blob or "BRVR" in blob or "SCHEMA" in blob:
        if not errors:
            errors.append("technical_validation")
    return errors


def _residual(root: dict[str, Any], body: dict[str, Any]) -> dict[str, Any]:
    leftover: dict[str, Any] = {}
    for key, value in {**root, **body}.items():
        if key in _KNOWN_KEYS:
            continue
        if value in (None, "", [], {}):
            continue
        leftover[str(key)] = (
            value if not isinstance(value, (dict, list)) else _text(value) or str(type(value).__name__)
        )
    return leftover


def _timeout(root: dict[str, Any], body: dict[str, Any], result: str, ack: str) -> bool:
    tokens = " ".join([result, ack, _text(root.get("Status")), _text(body.get("Status"))]).lower()
    return any(token in tokens.replace(" ", "") for token in _TIMEOUT_TOKENS) or any(
        t in tokens for t in ("timed out", "timeout")
    )


def _from_dict(data: dict[str, Any]) -> ParsedPriorAuthorization:
    root, body = _unwrap(data)
    header = root.get("Header") if isinstance(root.get("Header"), dict) else {}
    activities = _activities(body)
    result = _text(
        body.get("Result") or body.get("Decision") or root.get("Result") or root.get("Decision")
    )
    ack = _text(
        root.get("Status")
        or body.get("Status")
        or root.get("Ack")
        or data.get("Status")
    )
    error_flag = _bool(root.get("Error") if "Error" in root else body.get("Error"))
    end = _date(body.get("End") or body.get("ExpiryDate") or body.get("ValidTo"))
    expires = _datetime(body.get("End") or body.get("ExpiryDate") or body.get("ValidTo"))
    return ParsedPriorAuthorization(
        correlation_id=_text(
            root.get("CorrelationID")
            or body.get("CorrelationID")
            or header.get("CorrelationID")
            or root.get("TransactionID")
        )
        or None,
        sender_id=_text(header.get("SenderID") or root.get("SenderID")),
        receiver_id=_text(header.get("ReceiverID") or root.get("ReceiverID")),
        payer_id=_text(body.get("PayerID") or header.get("PayerID") or root.get("PayerID")),
        authorization_id=_text(body.get("ID") or body.get("IDPayer") or root.get("ID")),
        result=result,
        denial_codes=_denial_codes(body, activities),
        activities=activities,
        missing_documents=_missing_docs(body),
        start=_date(body.get("Start") or body.get("DateOrdered")),
        end=end,
        expires_at=expires,
        technical_errors=_technical_errors(root, body),
        error_flag=error_flag,
        ack_status=ack,
        timeout=_timeout(root, body, result, ack),
        residual=_residual(root, body),
    )
