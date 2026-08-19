"""
Payer / TPA routing for outbound EDCH transactions (WP-43).

BRVR:
- ECL-VR-095 / ECL-VR-155 — TPA is the ReceiverID; PayerID is the insurer
  (INS/SP), never the TPA.
- ECL-VR-003 / ECL-VR-005 — PayerID must be present and a valid insurer, not TPA.
"""

from __future__ import annotations

from dataclasses import dataclass, replace

from apps.claims.models import Payer, Tpa
from apps.common.enums import PayerType
from apps.integrations.edch.exceptions import EdchRoutingError

_INSURER_TYPES = frozenset({PayerType.INSURANCE, PayerType.GOVERNMENT})


@dataclass(frozen=True, slots=True)
class PayerRoute:
    payer_id: str
    receiver_id: str
    payer_code: str
    tpa_code: str | None
    via_tpa: bool


def _payer_id_for(payer: Payer) -> str:
    return (payer.license or payer.payer_code or "").strip()


def resolve_payer_route(payer: Payer | None, tpa: Tpa | None = None) -> PayerRoute:
    """
    Resolve eClaim PayerID + ReceiverID from canonical payer/TPA rows.

    Direct insurer: ReceiverID == PayerID.
    TPA channel: ReceiverID == TPA code, PayerID == insurer license/code.
    """
    if payer is None:
        raise EdchRoutingError(
            "Payer is required to route an EDCH eligibility request "
            "(ECL-VR-003/005/155)."
        )
    if not payer.active:
        raise EdchRoutingError(
            f"Payer {payer.payer_code!r} is inactive; request is unroutable."
        )
    if payer.type == PayerType.SELF_PAY:
        raise EdchRoutingError(
            f"Payer {payer.payer_code!r} is SelfPay; EDCH eligibility enquiry "
            "does not apply (ECL-VR-003/155)."
        )
    if payer.type not in _INSURER_TYPES:
        raise EdchRoutingError(
            f"Payer {payer.payer_code!r} type {payer.type!r} is not a valid "
            "insurer/SP for PayerID (ECL-VR-003/005/155)."
        )

    payer_id = _payer_id_for(payer)
    if not payer_id:
        raise EdchRoutingError(
            f"Payer {payer.payer_code!r} has no license or payer_code; "
            "request is unroutable (ECL-VR-003)."
        )

    if tpa is None:
        return PayerRoute(
            payer_id=payer_id,
            receiver_id=payer_id,
            payer_code=payer.payer_code,
            tpa_code=None,
            via_tpa=False,
        )

    if not tpa.active:
        raise EdchRoutingError(
            f"TPA {tpa.tpa_code!r} is inactive; request is unroutable "
            "(ECL-VR-095/155)."
        )
    receiver_id = (tpa.tpa_code or "").strip()
    if not receiver_id:
        raise EdchRoutingError(
            f"TPA for payer {payer.payer_code!r} has no tpa_code; "
            "ReceiverID cannot be resolved (ECL-VR-095/155)."
        )
    if receiver_id == payer_id:
        raise EdchRoutingError(
            f"TPA ReceiverID must differ from insurer PayerID "
            f"({payer_id!r}); TPA-as-receiver rule ECL-VR-095/155."
        )
    return PayerRoute(
        payer_id=payer_id,
        receiver_id=receiver_id,
        payer_code=payer.payer_code,
        tpa_code=receiver_id,
        via_tpa=True,
    )


def apply_receiver_overlay(route: PayerRoute, overlay: str | None) -> PayerRoute:
    """LLD WP-42 tenant_mappings.receiver_ids — overlay ReceiverID, never PayerID."""
    receiver = (overlay or "").strip()
    if not receiver:
        return route
    if receiver == route.payer_id and route.via_tpa:
        raise EdchRoutingError(
            f"TPA ReceiverID overlay must differ from insurer PayerID "
            f"({route.payer_id!r}); TPA-as-receiver rule ECL-VR-095/155."
        )
    return replace(
        route,
        receiver_id=receiver,
        via_tpa=receiver != route.payer_id,
        tpa_code=receiver if receiver != route.payer_id else None,
    )
