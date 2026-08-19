"""
eClaim amount / decimal rules for Claim.Submission (WP-45).

BRVR:
- ECL-VR-016 — Claim.Net = sum(Activity.Net)
- ECL-VR-014 — Claim.Gross >= Claim.PatientShare + Claim.Net
- ECL-VR-171..174 — Gross / PatientShare / Net / Activity.Net are 2-decimal AED
"""

from __future__ import annotations

from decimal import ROUND_HALF_UP, Decimal

from apps.integrations.edch.exceptions import EdchClaimSubmissionError

TWOPLACES = Decimal("0.01")


def money(value: Decimal | int | str | float | None) -> Decimal:
    if value is None:
        raise EdchClaimSubmissionError(
            "Amount is required and must have two decimal places (ECL-VR-171..174).",
            ecl_vr_id="ECL-VR-171",
        )
    quantized = Decimal(str(value)).quantize(TWOPLACES, rounding=ROUND_HALF_UP)
    return quantized


def format_money(value: Decimal) -> str:
    return f"{money(value):.2f}"


def validate_claim_amounts(
    *,
    gross: Decimal,
    patient_share: Decimal,
    net: Decimal,
    activity_nets: list[Decimal],
) -> None:
    gross = money(gross)
    patient_share = money(patient_share)
    net = money(net)
    activity_nets = [money(n) for n in activity_nets]

    summed = money(sum(activity_nets, Decimal("0.00")))
    if net != summed:
        raise EdchClaimSubmissionError(
            f"Claim.Net ({format_money(net)}) must equal sum of Activity.Net "
            f"({format_money(summed)}) (ECL-VR-016).",
            ecl_vr_id="ECL-VR-016",
        )
    if gross < (patient_share + net):
        raise EdchClaimSubmissionError(
            f"Claim.Gross ({format_money(gross)}) must be >= PatientShare + Net "
            f"({format_money(patient_share + net)}) (ECL-VR-014).",
            ecl_vr_id="ECL-VR-014",
        )
