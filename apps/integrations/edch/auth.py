"""
EDCH authentication / session handling (WP-42).

Builds an authenticated session for a tenant using Secrets-Manager-backed
credentials and the facility SenderID (``Tenant.facility_license``).

Actual SOAP UploadTransaction / GetNewTransactions calls belong to WP-49;
this module freezes the ``authenticate`` / ``get_session`` contract those
work packages depend on.
"""

from __future__ import annotations

import logging
import threading
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import UUID

from apps.integrations.edch.conf import EdchSettings, get_edch_settings
from apps.integrations.edch.credentials import (
    CredentialProvider,
    EdchCredentials,
    get_credential_provider,
)
from apps.integrations.edch.exceptions import (
    EdchAuthError,
    EdchSenderIdError,
)
from apps.integrations.edch.sender import resolve_facility

logger = logging.getLogger(__name__)


@dataclass(slots=True)
class EdchSession:
    """
    Short-lived authenticated context for one tenant/facility.

    Sensitive fields are omitted from ``repr`` / ``str``.
    """

    tenant_id: str
    sender_id: str
    environment: str
    base_url: str
    username: str
    credentials: EdchCredentials
    authenticated_at: datetime
    expires_at: datetime | None = None
    access_token: str | None = None
    correlation_prefix: str = "edch"
    metadata: dict[str, Any] = field(default_factory=dict)

    def __repr__(self) -> str:
        return (
            f"EdchSession(tenant_id={self.tenant_id!r}, sender_id={self.sender_id!r}, "
            f"environment={self.environment!r}, username={self.username!r}, "
            f"access_token={'***' if self.access_token else None}, "
            f"expires_at={self.expires_at!r})"
        )

    __str__ = __repr__

    def is_expired(self, *, skew_seconds: int = 0, now: datetime | None = None) -> bool:
        if self.expires_at is None:
            return False
        current = now or datetime.now(timezone.utc)
        return current >= (self.expires_at - timedelta(seconds=max(0, skew_seconds)))

    def authorization_headers(self) -> dict[str, str]:
        """
        Headers for later transport (WP-49). Token preferred; otherwise basic
        auth material is intentionally *not* placed here — callers use
        ``credentials`` via the SOAP client so passwords never hit logs as headers.
        """
        headers = {
            "X-Medexa-Sender-ID": self.sender_id,
            "X-Medexa-EDCH-Environment": self.environment,
            "X-Medexa-Tenant-ID": self.tenant_id,
        }
        if self.access_token:
            headers["Authorization"] = f"Bearer {self.access_token}"
        elif self.credentials.auth_mode == "api_key" and self.credentials.api_key:
            headers["X-API-Key"] = self.credentials.api_key
        return headers


class EdchAuthClient:
    """Authenticate to EDCH on behalf of a facility (SenderID = facility license)."""

    def __init__(
        self,
        *,
        edch_settings: EdchSettings | None = None,
        credential_provider: CredentialProvider | None = None,
        session_ttl_seconds: int = 3600,
    ):
        self._settings = edch_settings or get_edch_settings()
        self._credentials = credential_provider or get_credential_provider(self._settings)
        self._session_ttl_seconds = session_ttl_seconds
        self._sessions: dict[str, EdchSession] = {}
        self._lock = threading.Lock()

    def authenticate(self, tenant_id: str | UUID) -> EdchSession:
        tenant_key = str(tenant_id)
        try:
            facility = resolve_facility(tenant_key)
        except EdchSenderIdError:
            raise
        except Exception as exc:
            raise EdchAuthError(
                f"Unable to resolve SenderID for tenant {tenant_key!r}."
            ) from exc
        sender_id = facility.sender_id

        try:
            creds = self._credentials.get_for_tenant(
                tenant_key, sender_id=sender_id, slug=facility.slug or None
            )
        except TypeError:
            creds = self._credentials.get_for_tenant(tenant_key)
        except Exception as exc:
            raise EdchAuthError(
                f"EDCH authentication failed for tenant {tenant_key!r}: credentials unavailable."
            ) from exc

        if creds.sender_id and creds.sender_id != sender_id:
            raise EdchSenderIdError(
                f"Secret SenderID does not match tenant facility_license "
                f"(ECL-VR-052/056)."
            )

        now = datetime.now(timezone.utc)
        expires = now + timedelta(seconds=max(60, self._session_ttl_seconds))
        session = EdchSession(
            tenant_id=tenant_key,
            sender_id=sender_id,
            environment=self._settings.environment,
            base_url=(creds.endpoint or self._settings.base_url).rstrip("/"),
            username=creds.username,
            credentials=creds,
            authenticated_at=now,
            expires_at=expires,
            access_token=None,
            metadata={
                "mailbox_id": creds.mailbox_id,
                "auth_mode": creds.auth_mode,
                "facility_name": creds.facility_name,
            },
        )
        with self._lock:
            self._sessions[tenant_key] = session
        logger.info(
            "EDCH session established",
            extra={
                "tenant_id": tenant_key,
                "sender_id": sender_id,
                "environment": self._settings.environment,
                "auth_mode": creds.auth_mode,
            },
        )
        return session

    def get_session(self, tenant_id: str | UUID) -> EdchSession:
        tenant_key = str(tenant_id)
        skew = self._settings.session_refresh_skew_seconds
        with self._lock:
            existing = self._sessions.get(tenant_key)
        if existing and not existing.is_expired(skew_seconds=skew):
            return existing
        return self.authenticate(tenant_key)

    def invalidate(self, tenant_id: str | UUID) -> None:
        with self._lock:
            self._sessions.pop(str(tenant_id), None)

    def clear(self) -> None:
        with self._lock:
            self._sessions.clear()
