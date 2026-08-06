"""Denial-code families and historical contractual-vs-appealable rates."""

from __future__ import annotations

from decimal import Decimal

from django.db.models import Count, Q

from apps.reconciliation.models import ReconciliationReview, RemittanceLine

# Payer remittance denial / CARC-style codes → reason family.
# Ambiguous / unknown codes intentionally map to AMBIGUOUS (human review).
DENIAL_CODE_FAMILY: dict[str, str] = {
    "CO-45": RemittanceLine.InferredReason.CONTRACTUAL_WRITE_OFF,
    "CO-42": RemittanceLine.InferredReason.CONTRACTUAL_WRITE_OFF,
    "PR-45": RemittanceLine.InferredReason.CONTRACTUAL_WRITE_OFF,
    "CO-50": RemittanceLine.InferredReason.DENIED,
    "CO-151": RemittanceLine.InferredReason.GENUINE_UNDERPAYMENT,
    "CO-16": RemittanceLine.InferredReason.PAYER_ERROR,
    "CO-18": RemittanceLine.InferredReason.PAYER_ERROR,
    "CO-22": RemittanceLine.InferredReason.PAYER_ERROR,
    "OA-23": RemittanceLine.InferredReason.CONTRACTUAL_WRITE_OFF,
}

ADJUSTMENT_REASON_FAMILY: dict[str, str] = {
    "contractual_obligation": RemittanceLine.InferredReason.CONTRACTUAL_WRITE_OFF,
    "fee_schedule": RemittanceLine.InferredReason.CONTRACTUAL_WRITE_OFF,
    "medical_necessity": RemittanceLine.InferredReason.DENIED,
    "authorization": RemittanceLine.InferredReason.PAYER_ERROR,
    "duplicate": RemittanceLine.InferredReason.PAYER_ERROR,
    "eligibility": RemittanceLine.InferredReason.PAYER_ERROR,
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
    payer_id: int | None,
    cpt_code: str,
    denial_code: str = "",
) -> tuple[float | None, int]:
    """Share of past human reviews that accepted contractual write-off for this pattern."""
    if not payer_id or not cpt_code:
        return None, 0
    qs = ReconciliationReview.objects.filter(
        remittance__payer_id=payer_id,
        remittance__lines__cpt_code=cpt_code,
    )
    if denial_code:
        qs = qs.filter(remittance__lines__denial_code__iexact=denial_code)
    agg = qs.aggregate(
        total=Count("id", distinct=True),
        contractual=Count(
            "id",
            distinct=True,
            filter=Q(
                variance_reason=ReconciliationReview.VarianceReason.CONTRACTUAL_WRITE_OFF
            ),
        ),
    )
    total = agg["total"] or 0
    if total < 3:
        return None, total
    return (agg["contractual"] or 0) / total, total
