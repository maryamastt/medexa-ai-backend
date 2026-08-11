"""Denial-code families — ReconciliationReview removed; history rates stubbed."""

from __future__ import annotations

from decimal import Decimal

DENIAL_CODE_FAMILY: dict[str, str] = {
    "CO-45": "contractual_write_off",
    "CO-42": "contractual_write_off",
    "PR-45": "contractual_write_off",
    "CO-50": "denied",
    "CO-151": "genuine_underpayment",
    "CO-16": "payer_error",
    "CO-18": "payer_error",
    "CO-22": "payer_error",
    "OA-23": "contractual_write_off",
}

ADJUSTMENT_REASON_FAMILY: dict[str, str] = {
    "contractual_obligation": "contractual_write_off",
    "fee_schedule": "contractual_write_off",
    "medical_necessity": "denied",
    "authorization": "payer_error",
    "duplicate": "payer_error",
    "eligibility": "payer_error",
}


def family_for_line(*, denial_code: str, adjustment_reason: str) -> str | None:
    code = (denial_code or "").strip().upper()
    if code in DENIAL_CODE_FAMILY:
        return DENIAL_CODE_FAMILY[code]
    adj = (adjustment_reason or "").strip().lower()
    if adj in ADJUSTMENT_REASON_FAMILY:
        return ADJUSTMENT_REASON_FAMILY[adj]
    return None


def short_pay_pct(billed: Decimal, paid: Decimal) -> float | None:
    if billed <= 0:
        return None
    return float((billed - paid) / billed)


def historical_contractual_rate(
    *,
    payer_id=None,
    cpt_code: str = "",
    denial_code: str = "",
) -> tuple[float | None, int]:
    """ReconciliationReview deleted — no historical rate available."""
    return None, 0
