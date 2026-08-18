"""WP-47 — ClaimResponse projection (WP-36 canonical DecisionStatus)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Any

from django.utils.timezone import get_current_timezone, is_naive, make_aware

from apps.claims.models import DenialCode
from apps.common.enums import DecisionStatus
from apps.integrations.edch.classification import (
    ACK,
    CLINICAL_DECISION,
    TECHNICAL_REJECT,
    TIMEOUT,
)
from apps.integrations.edch.parsers.prior_authorization_response import (
    ParsedPriorAuthorization,
)


@dataclass(slots=True)
class ItemAdjudication:
    activity_id: str
    code: str
    decision: str
    denial_code: str | None
    approved_amount_aed: Decimal | None
    prior_authorization_id: str


@dataclass(slots=True)
class ClaimResponseCanonical:
    kind: str
    decision: str
    items: list[ItemAdjudication]
    denial_codes: list[str]
    invalid_denial_codes: list[str]
    missing_documents: list[str]
    expires_at: datetime | None
    prior_auth_ref: str
    fhir: dict[str, Any]
    fhir_id: str
    technical_errors: list[str]
    residual: list[str]

    def __repr__(self) -> str:
        return (
            f"ClaimResponseCanonical(kind={self.kind!r}, decision={self.decision!r}, "
            f"items={len(self.items)}, invalid_denial_codes={self.invalid_denial_codes!r})"
        )


def _norm(text: str) -> str:
    return (text or "").replace(" ", "").replace("-", "").replace("_", "").lower()


def _item_decision(raw: str, *, default: str) -> str:
    token = _norm(raw)
    if token in {"yes", "approved", "approve", "true"}:
        return DecisionStatus.APPROVED
    if token in {"no", "denied", "deny", "rejected", "false"}:
        return DecisionStatus.DENIED
    if token in {"partial", "partiallyapproved"}:
        return DecisionStatus.PARTIALLY_APPROVED
    if token in {
        "moreinformationrequired",
        "info",
        "information",
        "requestinformation",
        "pendinginfo",
    }:
        return DecisionStatus.MORE_INFORMATION_REQUIRED
    return default


def _header_decision(parsed: ParsedPriorAuthorization, kind: str) -> str:
    if kind in {ACK, TIMEOUT}:
        return DecisionStatus.PENDING
    if kind == TECHNICAL_REJECT:
        return DecisionStatus.PENDING
    token = _norm(parsed.result)
    if token in {"yes", "approved", "approve", "true"}:
        return DecisionStatus.APPROVED
    if token in {"no", "denied", "deny", "false"}:
        return DecisionStatus.DENIED
    if token in {"partial", "partiallyapproved"}:
        return DecisionStatus.PARTIALLY_APPROVED
    if token in {
        "moreinformationrequired",
        "info",
        "information",
        "requestinformation",
        "pendinginfo",
    }:
        return DecisionStatus.MORE_INFORMATION_REQUIRED
    if parsed.missing_documents:
        return DecisionStatus.MORE_INFORMATION_REQUIRED
    item_tokens = [_item_decision(a.result, default="") for a in parsed.activities]
    item_tokens = [t for t in item_tokens if t]
    if item_tokens:
        unique = set(item_tokens)
        if unique == {DecisionStatus.APPROVED}:
            return DecisionStatus.APPROVED
        if unique == {DecisionStatus.DENIED}:
            return DecisionStatus.DENIED
        if DecisionStatus.MORE_INFORMATION_REQUIRED in unique and unique == {
            DecisionStatus.MORE_INFORMATION_REQUIRED
        }:
            return DecisionStatus.MORE_INFORMATION_REQUIRED
        return DecisionStatus.PARTIALLY_APPROVED
    if parsed.denial_codes:
        return DecisionStatus.DENIED
    return DecisionStatus.PENDING


def _validate_denial_codes(codes: list[str]) -> tuple[list[str], list[str]]:
    unique = list(dict.fromkeys(c for c in codes if c))
    if not unique:
        return [], []
    known = set(
        DenialCode.objects.filter(code__in=unique).values_list("code", flat=True)
    )
    valid = [c for c in unique if c in known]
    invalid = [c for c in unique if c not in known]
    return valid, invalid


def _items(
    parsed: ParsedPriorAuthorization, header_decision: str
) -> list[ItemAdjudication]:
    rows: list[ItemAdjudication] = []
    for activity in parsed.activities:
        decision = _item_decision(activity.result, default=header_decision)
        if not activity.result and header_decision == DecisionStatus.PARTIALLY_APPROVED:
            decision = DecisionStatus.PENDING
        rows.append(
            ItemAdjudication(
                activity_id=activity.activity_id,
                code=activity.code,
                decision=decision,
                denial_code=activity.denial_code or None,
                approved_amount_aed=activity.approved_amount_aed,
                prior_authorization_id=activity.prior_authorization_id
                or parsed.authorization_id,
            )
        )
    return rows


def to_claim_response(
    parsed: ParsedPriorAuthorization,
    *,
    correlation_id: str,
    kind: str,
) -> ClaimResponseCanonical:
    decision = _header_decision(parsed, kind)
    valid_codes, invalid_codes = _validate_denial_codes(parsed.denial_codes)
    items = _items(parsed, decision)
    expires = parsed.expires_at
    if expires is not None and is_naive(expires):
        expires = make_aware(expires, get_current_timezone())
    fhir_id = f"cr-{correlation_id}"
    outcome = {
        ACK: "queued",
        TIMEOUT: "queued",
        TECHNICAL_REJECT: "error",
        CLINICAL_DECISION: "complete",
    }.get(kind, "complete")
    fhir = {
        "resourceType": "ClaimResponse",
        "id": fhir_id,
        "status": "active",
        "use": "preauthorization",
        "outcome": outcome,
        "disposition": decision,
        "preAuthRef": parsed.authorization_id or None,
        "item": [
            {
                "itemSequence": index,
                "extension": [{"url": "activity-id", "valueString": item.activity_id}],
                "adjudication": [
                    {
                        "category": {"text": item.decision},
                        **(
                            {
                                "amount": {
                                    "value": str(item.approved_amount_aed),
                                    "currency": "AED",
                                }
                            }
                            if item.approved_amount_aed is not None
                            else {}
                        ),
                    }
                ],
                **({"error": [{"code": item.denial_code}]} if item.denial_code else {}),
            }
            for index, item in enumerate(items, start=1)
        ],
        "error": (
            [{"code": code} for code in invalid_codes]
            + [{"diagnostics": msg} for msg in parsed.technical_errors]
        ),
    }
    return ClaimResponseCanonical(
        kind=kind,
        decision=decision,
        items=items,
        denial_codes=valid_codes,
        invalid_denial_codes=invalid_codes,
        missing_documents=list(parsed.missing_documents),
        expires_at=expires,
        prior_auth_ref=parsed.authorization_id,
        fhir=fhir,
        fhir_id=fhir_id,
        technical_errors=list(parsed.technical_errors),
        residual=sorted(str(k) for k in parsed.residual),
    )
