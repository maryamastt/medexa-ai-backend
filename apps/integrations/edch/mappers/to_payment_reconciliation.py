"""WP-48 — PaymentReconciliation / ERA ingest payloads (WP-38 canonical)."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date
from decimal import Decimal
from typing import Any

from apps.claims.models import DenialCode
from apps.integrations.edch.parsers.remittance_advice import (
    ParsedRemitClaim,
    ParsedRemittanceAdvice,
)


@dataclass(slots=True)
class EraIngestPayload:
    payment_reference: str
    transaction_reference: str | None
    claim_ref: str
    id_payer: str | None
    date_settlement: date | None
    lines: list[dict[str, Any]]
    xml_s3_key: str
    invalid_denial_codes: list[str] = field(default_factory=list)
    validation_warnings: list[str] = field(default_factory=list)
    eclaim_payload_id: str | None = None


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


def _collect_validation(
    parsed: ParsedRemittanceAdvice,
    claim: ParsedRemitClaim,
) -> tuple[list[str], list[str]]:
    """Return (invalid_denial_codes, validation_warnings) for BRVR ECL-VR-048/049/169."""
    codes = [a.denial_code for a in claim.activities if a.denial_code]
    _, invalid = _validate_denial_codes(codes)
    warnings: list[str] = []
    if not (parsed.payment_reference or "").strip():
        if any(
            (a.payment_amount_aed or Decimal("0")) > Decimal("0")
            for a in claim.activities
        ):
            warnings.append("ECL-VR-169:missing_payment_reference")
    for activity in claim.activities:
        net = activity.net_aed
        paid = activity.payment_amount_aed
        if net is not None and paid is not None and paid != net and not activity.denial_code:
            warnings.append(
                f"ECL-VR-049:activity_{activity.activity_id or '?'}:denial_code_required"
            )
        if activity.denial_code and activity.denial_code in invalid:
            warnings.append(
                f"ECL-VR-048:activity_{activity.activity_id or '?'}:invalid_denial_code"
            )
    return invalid, warnings


def to_era_ingest_payloads(
    parsed: ParsedRemittanceAdvice,
    *,
    message_id: str | None = None,
    xml_s3_key: str = "",
) -> list[EraIngestPayload]:
    """One ingest payload per claim settled in the Remittance.Advice file."""
    txn = parsed.transaction_reference or message_id
    key = xml_s3_key or (f"edch/inbound/remittance/{txn or parsed.payment_reference}.xml")
    settlement = parsed.date_settlement
    payloads: list[EraIngestPayload] = []
    for index, claim in enumerate(parsed.claims):
        claim_ref = (claim.claim_id or "").strip()
        if not claim_ref:
            continue
        pay_ref = parsed.payment_reference or txn or claim_ref
        if len(parsed.claims) > 1:
            pay_ref = f"{pay_ref}:{claim_ref}"
        elif index > 0:
            pay_ref = f"{pay_ref}-{index + 1}"
        invalid_codes, warnings = _collect_validation(parsed, claim)
        lines = [_line_row(activity, invalid_codes) for activity in claim.activities if activity.activity_id]
        payloads.append(
            EraIngestPayload(
                payment_reference=pay_ref,
                transaction_reference=txn,
                claim_ref=claim_ref,
                id_payer=claim.id_payer or parsed.id_payer or None,
                date_settlement=settlement,
                lines=lines,
                xml_s3_key=key,
                invalid_denial_codes=sorted(set(invalid_codes)),
                validation_warnings=warnings,
            )
        )
    return payloads


def _line_row(activity, invalid_codes: list[str]) -> dict[str, Any]:
    row: dict[str, Any] = {
        "activity_id": activity.activity_id,
        "code": activity.code or "UNKNOWN",
    }
    if activity.net_aed is not None:
        row["net_aed"] = str(activity.net_aed)
    if activity.payment_amount_aed is not None:
        row["payment_amount_aed"] = str(activity.payment_amount_aed)
    if activity.denial_code and activity.denial_code not in invalid_codes:
        row["denial_code"] = activity.denial_code
    elif activity.denial_code:
        row["invalid_denial_code"] = activity.denial_code
    if activity.adjustment_reason:
        row["adjustment_reason"] = activity.adjustment_reason
    return row


def era_payload_to_dict(payload: EraIngestPayload) -> dict[str, Any]:
    body: dict[str, Any] = {
        "payment_reference": payload.payment_reference,
        "claim_ref": payload.claim_ref,
        "lines": payload.lines,
        "xml_s3_key": payload.xml_s3_key,
    }
    if payload.transaction_reference:
        body["transaction_reference"] = payload.transaction_reference
    if payload.id_payer:
        body["id_payer"] = payload.id_payer
    if payload.date_settlement:
        body["date_settlement"] = payload.date_settlement.isoformat()
    if payload.invalid_denial_codes:
        body["invalid_denial_codes"] = payload.invalid_denial_codes
    if payload.validation_warnings:
        body["validation_warnings"] = payload.validation_warnings
    if payload.eclaim_payload_id:
        body["eclaim_payload_id"] = payload.eclaim_payload_id
    return body
