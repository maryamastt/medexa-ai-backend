"""Per-facility PKI identity (WP-50). Public cert + KMS key ARN only — no private keys."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any
from uuid import UUID

from django.utils import timezone

from apps.accounts.models import Tenant
from apps.integrations.edch.conf import get_edch_settings
from apps.integrations.edch.exceptions import EdchSigningError
from apps.integrations.edch.sender import resolve_sender_id

SETTINGS_KEY = "edch_signing"


@dataclass(slots=True)
class SigningIdentity:
    tenant_id: str
    sender_id: str
    key_id: str
    certificate_cn: str
    certificate_pem: str
    expires_at: date | None
    status: str = "active"

    def __repr__(self) -> str:
        return (
            f"SigningIdentity(tenant_id={self.tenant_id!r}, sender_id={self.sender_id!r}, "
            f"key_id={self.key_id!r}, certificate_cn={self.certificate_cn!r}, "
            f"expires_at={self.expires_at!r}, status={self.status!r})"
        )

    def days_until_expiry(self, *, today: date | None = None) -> int | None:
        if self.expires_at is None:
            return None
        return (self.expires_at - (today or timezone.localdate())).days

    def is_expired(self, *, today: date | None = None) -> bool:
        days = self.days_until_expiry(today=today)
        return days is not None and days < 0

    def is_expiring(self, *, today: date | None = None, alarm_days: int | None = None) -> bool:
        alarm = alarm_days
        if alarm is None:
            alarm = get_edch_settings().signing_expiry_alarm_days
        days = self.days_until_expiry(today=today)
        return days is not None and 0 <= days <= alarm


def _as_date(value: Any) -> date | None:
    if value in (None, ""):
        return None
    if isinstance(value, datetime):
        return value.date()
    if isinstance(value, date):
        return value
    return date.fromisoformat(str(value)[:10])


def resolve_signing_identity(
    tenant_id: str | UUID,
    *,
    expected_sender_id: str | None = None,
    allow_expired: bool = False,
) -> SigningIdentity:
    tenant = Tenant.objects.get(pk=tenant_id)
    sender_id = resolve_sender_id(tenant.id)
    if expected_sender_id and expected_sender_id != sender_id:
        raise EdchSigningError(
            f"Signing identity sender {sender_id!r} does not match "
            f"payload SenderID {expected_sender_id!r}."
        )
    meta = (tenant.settings or {}).get(SETTINGS_KEY) or {}
    key_id = (meta.get("kms_key_arn") or tenant.kms_key_arn or "").strip()
    if not key_id:
        raise EdchSigningError(
            f"Tenant {tenant_id!r} has no KMS signing key (set tenant.kms_key_arn "
            "or settings.edch_signing.kms_key_arn)."
        )
    expires = _as_date(meta.get("expires_at"))
    status = str(meta.get("status") or "active")
    identity = SigningIdentity(
        tenant_id=str(tenant.id),
        sender_id=sender_id,
        key_id=key_id,
        certificate_cn=str(meta.get("certificate_cn") or f"PKI:cn={tenant.slug}"),
        certificate_pem=str(meta.get("certificate_pem") or ""),
        expires_at=expires,
        status=status,
    )
    if identity.is_expired() and not allow_expired:
        raise EdchSigningError(
            f"Signing certificate for sender {sender_id!r} is expired."
        )
    return identity


def upsert_signing_identity(
    tenant: Tenant,
    *,
    kms_key_arn: str,
    certificate_cn: str,
    certificate_pem: str = "",
    expires_at: date | None = None,
    status: str = "active",
) -> SigningIdentity:
    """Store public cert metadata + KMS ARN. Never accepts a private key."""
    if "PRIVATE KEY" in (certificate_pem or "").upper():
        raise EdchSigningError(
            "Private keys must not be stored on the signing identity; use KMS."
        )
    settings_blob = dict(tenant.settings or {})
    settings_blob[SETTINGS_KEY] = {
        "kms_key_arn": kms_key_arn,
        "certificate_cn": certificate_cn,
        "certificate_pem": certificate_pem,
        "expires_at": expires_at.isoformat() if expires_at else None,
        "status": status,
    }
    tenant.settings = settings_blob
    tenant.kms_key_arn = kms_key_arn
    tenant.save(update_fields=["settings", "kms_key_arn", "updated_at"])
    return resolve_signing_identity(tenant.id)


def identities_nearing_expiry(*, today: date | None = None) -> list[SigningIdentity]:
    """Expiry alarm feed (CloudWatch/SNS can poll this)."""
    alarm_days = get_edch_settings().signing_expiry_alarm_days
    current = today or timezone.localdate()
    found: list[SigningIdentity] = []
    for tenant in Tenant.objects.exclude(kms_key_arn__isnull=True).exclude(kms_key_arn=""):
        try:
            identity = resolve_signing_identity(tenant.id, allow_expired=True)
        except EdchSigningError:
            continue
        if identity.is_expired(today=current) or identity.is_expiring(
            today=current, alarm_days=alarm_days
        ):
            found.append(identity)
    return found
