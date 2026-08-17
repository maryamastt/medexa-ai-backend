"""WP-48 — parse Remittance.Advice XML without PHI in logs."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any
from xml.etree import ElementTree as ET

from apps.integrations.edch.exceptions import EdchInboundError


@dataclass(slots=True)
class ParsedRemitActivity:
    activity_id: str
    code: str
    net_aed: Decimal | None
    payment_amount_aed: Decimal | None
    denial_code: str = ""
    adjustment_reason: str = ""


@dataclass(slots=True)
class ParsedRemitClaim:
    claim_id: str
    id_payer: str = ""
    activities: list[ParsedRemitActivity] = field(default_factory=list)


@dataclass(slots=True)
class ParsedRemittanceAdvice:
    transaction_reference: str | None
    payment_reference: str
    date_settlement: date | None
    id_payer: str
    sender_id: str
    receiver_id: str
    claims: list[ParsedRemitClaim]
    residual: dict[str, Any] = field(default_factory=dict)

    def __repr__(self) -> str:
        return (
            f"ParsedRemittanceAdvice(payment_reference={self.payment_reference!r}, "
            f"transaction_reference={self.transaction_reference!r}, "
            f"claims={len(self.claims)}, activities="
            f"{sum(len(c.activities) for c in self.claims)})"
        )


def parse_remittance_advice(body: bytes | str | dict[str, Any]) -> ParsedRemittanceAdvice:
    if isinstance(body, dict):
        data = body
        return _from_dict(data)
    raw = body.encode("utf-8") if isinstance(body, str) else body
    if not raw or not raw.strip():
        raise EdchInboundError("Remittance.Advice payload is empty.")
    stripped = raw.lstrip()
    if stripped.startswith(b"{") or stripped.startswith(b"["):
        try:
            data = json.loads(stripped.decode("utf-8"))
        except json.JSONDecodeError as exc:
            raise EdchInboundError("Remittance.Advice JSON is invalid.") from exc
        if not isinstance(data, dict):
            raise EdchInboundError("Remittance.Advice JSON must be an object.")
        return _from_dict(data)
    return _from_xml(stripped)


def _from_xml(raw: bytes) -> ParsedRemittanceAdvice:
    try:
        root = ET.fromstring(raw)
    except ET.ParseError as exc:
        raise EdchInboundError("Remittance.Advice XML is invalid.") from exc
    tag = root.tag.split("}", 1)[-1]
    if tag not in {"Remittance.Advice", "RemittanceAdvice"}:
        raise EdchInboundError(
            f"Expected Remittance.Advice root element, got {tag!r}."
        )
    header = root.find("Header")
    payment = root.find("Payment")
    claims: list[ParsedRemitClaim] = []
    for claim_el in root.findall("Claim"):
        claims.append(_parse_claim(claim_el))
    if not claims and root.find("Claim") is not None:
        claims.append(_parse_claim(root.find("Claim")))
    payment_reference = _text(payment, "PaymentReference") or _text(payment, "ID") or _text(
        header, "TransactionID"
    )
    txn_ref = (
        _text(header, "TransactionID")
        or _text(header, "FileID")
        or _text(payment, "TransactionReference")
        or None
    )
    return ParsedRemittanceAdvice(
        transaction_reference=txn_ref or None,
        payment_reference=payment_reference or txn_ref or "",
        date_settlement=_date(
            _text(payment, "DateSettlement") or _text(payment, "SettlementDate")
        ),
        id_payer=_text(payment, "IDPayer") or _text(payment, "PayerID"),
        sender_id=_text(header, "SenderID"),
        receiver_id=_text(header, "ReceiverID"),
        claims=claims,
    )


def _parse_claim(claim_el: ET.Element | None) -> ParsedRemitClaim:
    if claim_el is None:
        return ParsedRemitClaim(claim_id="")
    activities: list[ParsedRemitActivity] = []
    for act in claim_el.findall("Activity"):
        activities.append(
            ParsedRemitActivity(
                activity_id=_text(act, "ID"),
                code=_text(act, "Code"),
                net_aed=_money(_text(act, "Net") or _text(act, "BilledAmount")),
                payment_amount_aed=_money(
                    _text(act, "PaymentAmount")
                    or _text(act, "PaidAmount")
                    or _text(act, "Payment")
                ),
                denial_code=_text(act, "DenialCode"),
                adjustment_reason=_text(act, "AdjustmentReason")
                or _text(act, "Comment"),
            )
        )
    return ParsedRemitClaim(
        claim_id=_text(claim_el, "ID"),
        id_payer=_text(claim_el, "IDPayer"),
        activities=activities,
    )


def _text(parent: ET.Element | None, tag: str) -> str:
    if parent is None:
        return ""
    child = parent.find(tag)
    return (child.text or "").strip() if child is not None else ""


def _money(value: str) -> Decimal | None:
    text = (value or "").replace(",", "").strip()
    if not text:
        return None
    try:
        return Decimal(text)
    except InvalidOperation:
        return None


def _date(value: str) -> date | None:
    text = (value or "").strip()
    if not text:
        return None
    for fmt in ("%d/%m/%Y", "%Y-%m-%d", "%Y%m%d"):
        try:
            return datetime.strptime(text[:10] if fmt == "%Y-%m-%d" else text, fmt).date()
        except ValueError:
            continue
    return None


def _from_dict(data: dict[str, Any]) -> ParsedRemittanceAdvice:
    payment_reference = str(
        data.get("payment_reference") or data.get("remittance_number") or ""
    ).strip()
    claims: list[ParsedRemitClaim] = []
    claim_ref = str(data.get("claim_ref") or data.get("claim_id") or "").strip()
    line_rows = data.get("lines") or []
    if claim_ref or line_rows:
        activities = []
        for row in line_rows:
            if not isinstance(row, dict):
                continue
            activities.append(
                ParsedRemitActivity(
                    activity_id=str(row.get("activity_id") or row.get("line_number") or ""),
                    code=str(row.get("code") or row.get("cpt_code") or ""),
                    net_aed=_money(str(row.get("net_aed") or row.get("billed_amount") or "")),
                    payment_amount_aed=_money(
                        str(row.get("payment_amount_aed") or row.get("paid_amount") or "")
                    ),
                    denial_code=str(row.get("denial_code") or ""),
                    adjustment_reason=str(row.get("adjustment_reason") or ""),
                )
            )
        claims.append(ParsedRemitClaim(claim_id=claim_ref, activities=activities))
    settlement = data.get("date_settlement") or data.get("paid_at")
    if isinstance(settlement, str) and settlement:
        settlement = _date(settlement[:10])
    return ParsedRemittanceAdvice(
        transaction_reference=(data.get("transaction_reference") or None),
        payment_reference=payment_reference,
        date_settlement=settlement if isinstance(settlement, date) else None,
        id_payer=str(data.get("id_payer") or ""),
        sender_id=str(data.get("sender_id") or ""),
        receiver_id=str(data.get("receiver_id") or ""),
        claims=claims,
    )
