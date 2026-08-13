"""
Denial-code families (WP-81 reason classification) and the WP-91 appeal
priority score.

The score's weighting is fixed by contract — Medexa-API-Specification §5.9
`AppealScore`: urgency 50%, value 30%, winnability 20% — and every component is
exposed alongside the total so a ranking is explainable rather than opaque.
"""

from __future__ import annotations

from decimal import Decimal, ROUND_HALF_UP

from django.conf import settings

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

# §5.9 AppealScore weights. Contractual, not tunable.
URGENCY_WEIGHT = Decimal("0.50")
VALUE_WEIGHT = Decimal("0.30")
WINNABILITY_WEIGHT = Decimal("0.20")


def family_for_line(*, denial_code: str, adjustment_reason: str) -> str | None:
    code = (denial_code or "").strip().upper()
    if code in DENIAL_CODE_FAMILY:
        return DENIAL_CODE_FAMILY[code]
    adj = (adjustment_reason or "").strip().lower()
    if adj in ADJUSTMENT_REASON_FAMILY:
        return ADJUSTMENT_REASON_FAMILY[adj]
    return None


def _pct(value: Decimal) -> Decimal:
    """Clamp to the spec's 0–100 Percentage, two decimals (§4.2)."""
    return min(Decimal("100"), max(Decimal("0"), value)).quantize(
        Decimal("0.01"), rounding=ROUND_HALF_UP
    )


def appeal_window_days(tenant) -> int:
    """Days from settlement in which an appeal may still be filed.

    Configuration, not a constant: the window is a payer/regulator term, and a
    facility on a different contract has a different one.
    """
    configured = (getattr(tenant, "settings", None) or {}).get("appeal_window_days")
    if configured is None:
        configured = getattr(settings, "APPEAL_WINDOW_DAYS", 30)
    return int(configured)


def urgency_score(*, days_remaining: int, window_days: int) -> Decimal:
    """Weight 50% — days remaining to the appeal deadline (§5.9).

    Rises as the window closes; a time-barred denial scores the maximum
    because it is the most urgent thing on the queue until it is written off.
    """
    if window_days <= 0:
        return Decimal("100")
    consumed = Decimal(window_days - max(days_remaining, 0)) / Decimal(window_days)
    return _pct(consumed * Decimal("100"))


def value_score(amount_aed: Decimal, *, tenant=None) -> Decimal:
    """Weight 30% — amount at stake, scaled against the facility's own ceiling."""
    ceiling = (getattr(tenant, "settings", None) or {}).get("appeal_value_ceiling_aed")
    if ceiling is None:
        ceiling = getattr(settings, "APPEAL_VALUE_CEILING_AED", "10000.00")
    ceiling = Decimal(str(ceiling))
    if ceiling <= 0:
        return Decimal("0")
    return _pct(Decimal(str(amount_aed)) / ceiling * Decimal("100"))


def winnability_score(*, tenant, payer) -> Decimal:
    """Weight 20% — predicted overturn rate for this payer.

    ponytail: uses the payer's most recent rolled-up approval_rate as the
    proxy. A denial-code-conditioned overturn model (payer x denial) is WP-92's
    learned-rules work; until that exists this is the only measured signal in
    the schema, and it is better than a constant.
    """
    if payer is None:
        return _pct(Decimal(str(getattr(settings, "APPEAL_DEFAULT_WINNABILITY", "50.00"))))
    from apps.claims.models import PayerStats

    stats = (
        PayerStats.objects.filter(tenant=tenant, payer=payer)
        .exclude(approval_rate__isnull=True)
        .order_by("-computed_at")
        .first()
    )
    if stats is None:
        return _pct(Decimal(str(getattr(settings, "APPEAL_DEFAULT_WINNABILITY", "50.00"))))
    return _pct(Decimal(str(stats.approval_rate)))


def appeal_score(
    *, amount_aed: Decimal, days_remaining: int, window_days: int, tenant, payer
) -> dict[str, Decimal]:
    """The §5.9 AppealScore: total plus its three components."""
    urgency = urgency_score(days_remaining=days_remaining, window_days=window_days)
    value = value_score(amount_aed, tenant=tenant)
    winnability = winnability_score(tenant=tenant, payer=payer)
    total = _pct(
        urgency * URGENCY_WEIGHT + value * VALUE_WEIGHT + winnability * WINNABILITY_WEIGHT
    )
    return {
        "total": total,
        "urgency": urgency,
        "value": value,
        "winnability": winnability,
    }
