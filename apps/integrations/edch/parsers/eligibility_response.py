"""WP-46 — parse an EDCH eligibility response (XML or JSON) without PHI in logs."""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any
from xml.etree import ElementTree as ET

from apps.integrations.edch.exceptions import EdchInboundError


@dataclass(slots=True)
class ParsedMember:
    member_id: str = ""
    emirates_id: str = ""
    status: str = ""


@dataclass(slots=True)
class ParsedBenefit:
    category: str
    covered: bool
    copay_aed: Decimal | None = None
    coinsurance_pct: Decimal | None = None
    limit_aed: Decimal | None = None
    remaining_aed: Decimal | None = None
    note: str = ""


@dataclass(slots=True)
class ParsedEligibilityResponse:
    correlation_id: str | None
    sender_id: str
    receiver_id: str
    payer_id: str
    members: list[ParsedMember]
    eligible: bool | None
    network: str
    effective_from: date | None
    effective_to: date | None
    deductible_aed: Decimal | None
    deductible_remaining_aed: Decimal | None
    referral_required: bool | None
    auth_required: bool | None
    benefits: list[ParsedBenefit]
    check_hints: dict[str, str]
    residual: dict[str, Any] = field(default_factory=dict)
    service_date: date | None = None

    def __repr__(self) -> str:
        return (
            f"ParsedEligibilityResponse(correlation_id={self.correlation_id!r}, "
            f"payer_id={self.payer_id!r}, members={len(self.members)}, "
            f"eligible={self.eligible!r}, benefits={len(self.benefits)}, "
            f"uncertain={list(self.residual)})"
        )


_KNOWN_RESPONSE_KEYS = frozenset(
    {
        "Header",
        "CorrelationID",
        "EligibilityResponse",
        "EligibilityRequest",
        "PayerID",
        "Member",
        "MemberID",
        "EmiratesIDNumber",
        "Status",
        "Eligible",
        "Network",
        "NetworkStatus",
        "EffectiveFrom",
        "EffectiveTo",
        "Deductible",
        "DeductibleRemaining",
        "ReferralRequired",
        "AuthRequired",
        "Benefit",
        "Benefits",
        "Membership",
        "CoverageValidity",
        "DemographicMatch",
        "ProcedureCoverage",
        "ServiceDate",
        "Procedure",
    }
)


def parse_eligibility_response(body: bytes | str | dict[str, Any]) -> ParsedEligibilityResponse:
    if isinstance(body, dict):
        data = body
    else:
        raw = body.encode("utf-8") if isinstance(body, str) else body
        if not raw or not raw.strip():
            raise EdchInboundError("Eligibility response payload is empty.")
        stripped = raw.lstrip()
        if stripped.startswith(b"{") or stripped.startswith(b"["):
            try:
                data = json.loads(stripped.decode("utf-8"))
            except json.JSONDecodeError as exc:
                raise EdchInboundError("Eligibility response JSON is invalid.") from exc
        else:
            data = _xml_to_dict(stripped)
    if not isinstance(data, dict):
        raise EdchInboundError("Eligibility response must be an object.")
    return _from_dict(data)


def _xml_to_dict(raw: bytes) -> dict[str, Any]:
    try:
        root = ET.fromstring(raw)
    except ET.ParseError as exc:
        raise EdchInboundError("Eligibility response XML is invalid.") from exc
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
    for fmt in ("%Y-%m-%d", "%d/%m/%Y", "%Y%m%d"):
        try:
            return datetime.strptime(text[:10] if fmt == "%Y-%m-%d" else text, fmt).date()
        except ValueError:
            continue
    return None


def _money(value: Any) -> Decimal | None:
    text = _text(value).replace(",", "")
    if not text:
        return None
    try:
        return Decimal(text)
    except InvalidOperation:
        return None


def _unwrap(data: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    """Return (header-ish root, eligibility body)."""
    if "Eligibility.Response" in data:
        root = data["Eligibility.Response"]
        if isinstance(root, dict):
            body = root.get("EligibilityResponse") or root
            return root, body if isinstance(body, dict) else root
    if "EligibilityResponse" in data:
        body = data["EligibilityResponse"]
        return data, body if isinstance(body, dict) else data
    return data, data


def _members(body: dict[str, Any]) -> list[ParsedMember]:
    found: list[ParsedMember] = []
    for item in _as_list(body.get("Member")):
        if isinstance(item, dict):
            found.append(
                ParsedMember(
                    member_id=_text(item.get("MemberID") or item.get("ID")),
                    emirates_id=_text(item.get("EmiratesIDNumber") or item.get("EmiratesID")),
                    status=_text(item.get("Status") or item.get("Eligible")),
                )
            )
        elif _text(item):
            found.append(ParsedMember(member_id=_text(item)))
    if not found and _text(body.get("MemberID")):
        found.append(
            ParsedMember(
                member_id=_text(body.get("MemberID")),
                emirates_id=_text(body.get("EmiratesIDNumber")),
                status=_text(body.get("Status") or body.get("Eligible")),
            )
        )
    return [m for m in found if m.member_id or m.emirates_id or m.status]


def _benefits(body: dict[str, Any]) -> list[ParsedBenefit]:
    rows: list[ParsedBenefit] = []
    raw = body.get("Benefit") if "Benefit" in body else body.get("Benefits")
    for item in _as_list(raw):
        if not isinstance(item, dict):
            continue
        covered = _bool(item.get("Covered"))
        rows.append(
            ParsedBenefit(
                category=_text(item.get("Category") or item.get("Type") or "unknown"),
                covered=True if covered is None else covered,
                copay_aed=_money(item.get("Copay") or item.get("CopayAED")),
                coinsurance_pct=_money(item.get("Coinsurance") or item.get("CoinsurancePct")),
                limit_aed=_money(item.get("Limit") or item.get("LimitAED")),
                remaining_aed=_money(item.get("Remaining") or item.get("RemainingAED")),
                note=_text(item.get("Note") or item.get("Description")),
            )
        )
    return rows


def _eligible(body: dict[str, Any], members: list[ParsedMember]) -> bool | None:
    flag = _bool(body.get("Eligible"))
    if flag is not None:
        return flag
    statuses = [m.status.lower() for m in members if m.status]
    if any(s in {"noteligible", "not eligible", "ineligible", "inactive", "no"} for s in statuses):
        return False
    if any(s in {"eligible", "active", "yes", "pass"} for s in statuses):
        return True
    text = _text(body.get("Status")).lower()
    if text in {"eligible", "active"}:
        return True
    if text in {"noteligible", "not eligible", "ineligible"}:
        return False
    return None


def _residual(root: dict[str, Any], body: dict[str, Any]) -> dict[str, Any]:
    leftover: dict[str, Any] = {}
    for key, value in {**root, **body}.items():
        if key in _KNOWN_RESPONSE_KEYS:
            continue
        if value in (None, "", [], {}):
            continue
        leftover[str(key)] = value if not isinstance(value, (dict, list)) else _text(value) or str(type(value).__name__)
    return leftover


def _from_dict(data: dict[str, Any]) -> ParsedEligibilityResponse:
    root, body = _unwrap(data)
    header = root.get("Header") if isinstance(root.get("Header"), dict) else {}
    members = _members(body)
    return ParsedEligibilityResponse(
        correlation_id=_text(root.get("CorrelationID") or body.get("CorrelationID")) or None,
        sender_id=_text(header.get("SenderID") or root.get("SenderID")),
        receiver_id=_text(header.get("ReceiverID") or root.get("ReceiverID")),
        payer_id=_text(body.get("PayerID") or header.get("PayerID")),
        members=members,
        eligible=_eligible(body, members),
        network=_text(body.get("Network") or body.get("NetworkStatus")),
        effective_from=_date(body.get("EffectiveFrom") or body.get("CoverageStart")),
        effective_to=_date(body.get("EffectiveTo") or body.get("CoverageEnd")),
        deductible_aed=_money(body.get("Deductible") or body.get("DeductibleAED")),
        deductible_remaining_aed=_money(
            body.get("DeductibleRemaining") or body.get("DeductibleRemainingAED")
        ),
        referral_required=_bool(body.get("ReferralRequired")),
        auth_required=_bool(body.get("AuthRequired") or body.get("AuthorizationRequired")),
        benefits=_benefits(body),
        check_hints={
            "membership": _text(body.get("Membership")),
            "coverage_validity": _text(body.get("CoverageValidity")),
            "demographic_match": _text(body.get("DemographicMatch")),
            "procedure_coverage": _text(body.get("ProcedureCoverage")),
        },
        residual=_residual(root, body),
        service_date=_date(body.get("ServiceDate")),
    )
