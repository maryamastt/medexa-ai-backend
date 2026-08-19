"""
SenderID resolution (WP-42).

Facility DHA eClaimLink license is the SenderID on every transaction
(SOW WP-42; BRVR ECL-VR-052 / ECL-VR-056 — license must be allowed).
"""

from __future__ import annotations

from dataclasses import dataclass
from uuid import UUID

from apps.integrations.edch.exceptions import EdchSenderIdError


@dataclass(frozen=True, slots=True)
class FacilityIdentity:
    tenant_id: str
    sender_id: str
    slug: str


def resolve_facility(tenant_id: str | UUID) -> FacilityIdentity:
    """Tenant + facility license (SenderID) + slug for LLD tenant_mappings."""
    from apps.accounts.models import Tenant

    try:
        tenant = Tenant.objects.get(pk=tenant_id)
    except Tenant.DoesNotExist as exc:
        raise EdchSenderIdError(
            f"Tenant {tenant_id!r} not found; cannot resolve SenderID."
        ) from exc

    license_id = (tenant.facility_license or "").strip()
    if not license_id:
        raise EdchSenderIdError(
            f"Tenant {tenant_id!r} has no facility_license (SenderID). "
            "Provision the eClaimLink facility license before EDCH dispatch "
            "(ECL-VR-052 / ECL-VR-056)."
        )
    return FacilityIdentity(
        tenant_id=str(tenant.id),
        sender_id=license_id,
        slug=(tenant.slug or "").strip(),
    )


def resolve_sender_id(tenant_id: str | UUID) -> str:
    """
    Return the facility SenderID for ``tenant_id``.

    Source of truth: ``accounts.Tenant.facility_license``.
    """
    return resolve_facility(tenant_id).sender_id
