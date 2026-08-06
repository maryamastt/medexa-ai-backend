"""Standalone mock ERA payloads for reconciliation demos (no live payer EDI)."""

from __future__ import annotations

from datetime import date
from typing import Any


def era_full_payment(*, claim_number: str, payer_code: str = "DAMAN", cpt: str = "99213", billed: str = "150.00") -> dict[str, Any]:
    return {
        "remittance_number": f"ERA-FULL-{claim_number}",
        "claim_ref": claim_number,
        "payer_code": payer_code,
        "paid_at": date.today().isoformat(),
        "lines": [
            {
                "cpt_code": cpt,
                "billed_amount": billed,
                "paid_amount": billed,
                "denial_code": "",
                "adjustment_reason": "",
            }
        ],
    }


def era_contractual_short(*, claim_number: str, payer_code: str = "DAMAN", cpt: str = "97110", billed: str = "450.00", paid: str = "390.00") -> dict[str, Any]:
    return {
        "remittance_number": f"ERA-CO45-{claim_number}",
        "claim_ref": claim_number,
        "payer_code": payer_code,
        "paid_at": date.today().isoformat(),
        "lines": [
            {
                "cpt_code": cpt,
                "billed_amount": billed,
                "paid_amount": paid,
                "denial_code": "CO-45",
                "adjustment_reason": "contractual_obligation",
            }
        ],
    }


def era_denied_line(*, claim_number: str, payer_code: str = "SUKOON", cpt: str = "27447", billed: str = "18000.00") -> dict[str, Any]:
    return {
        "remittance_number": f"ERA-CO50-{claim_number}",
        "claim_ref": claim_number,
        "payer_code": payer_code,
        "paid_at": date.today().isoformat(),
        "lines": [
            {
                "cpt_code": cpt,
                "billed_amount": billed,
                "paid_amount": "0.00",
                "denial_code": "CO-50",
                "adjustment_reason": "medical_necessity",
            }
        ],
    }


def era_genuine_underpay(*, claim_number: str, payer_code: str = "NEXTCARE", cpt: str = "99214", billed: str = "250.00", paid: str = "100.00") -> dict[str, Any]:
    return {
        "remittance_number": f"ERA-CO151-{claim_number}",
        "claim_ref": claim_number,
        "payer_code": payer_code,
        "paid_at": date.today().isoformat(),
        "lines": [
            {
                "cpt_code": cpt,
                "billed_amount": billed,
                "paid_amount": paid,
                "denial_code": "CO-151",
                "adjustment_reason": "",
            }
        ],
    }


def era_ambiguous(*, claim_number: str, payer_code: str = "NEURON", cpt: str = "20610", billed: str = "600.00", paid: str = "300.00") -> dict[str, Any]:
    """Short pay with unknown denial code → needs_review."""
    return {
        "remittance_number": f"ERA-AMB-{claim_number}",
        "claim_ref": claim_number,
        "payer_code": payer_code,
        "paid_at": date.today().isoformat(),
        "lines": [
            {
                "cpt_code": cpt,
                "billed_amount": billed,
                "paid_amount": paid,
                "denial_code": "XX-99",
                "adjustment_reason": "",
            }
        ],
    }


def era_unmatched(*, payer_code: str = "DAMAN") -> dict[str, Any]:
    return {
        "remittance_number": f"ERA-UNMATCHED-{date.today().strftime('%Y%m%d')}-1",
        "claim_ref": "CLM-DOES-NOT-EXIST",
        "payer_code": payer_code,
        "paid_at": date.today().isoformat(),
        "lines": [
            {
                "cpt_code": "99213",
                "billed_amount": "150.00",
                "paid_amount": "150.00",
                "denial_code": "",
                "adjustment_reason": "",
            }
        ],
    }
