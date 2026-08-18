"""
Facility EDCH/DHPO credentials (WP-42).

Production: AWS Secrets Manager via IAM role (LLD §9.6).
Local/test: injectable map or EDCH_LOCAL_CREDENTIALS_JSON — never used in
PRODUCTION alongside live credentials (guarded in conf).

Accepts both:
- legacy ``{tenant_id: {username, password, ...}}``
- LLD bundled document (``environments`` + ``tenant_mappings``)
"""

from __future__ import annotations

import json
import logging
import threading
import time
from dataclasses import dataclass, field
from typing import Any, Protocol

from apps.integrations.edch.conf import EdchSettings, get_edch_settings
from apps.integrations.edch.exceptions import EdchCredentialError

logger = logging.getLogger(__name__)

_SENSITIVE_KEYS = frozenset(
    {
        "password",
        "secret",
        "token",
        "api_key",
        "apikey",
        "access_key",
        "private_key",
        "client_secret",
        "edch_client_secret",
        "edch_api_key",
        "edch_password",
    }
)

AUTH_PASSWORD = "password"
AUTH_OAUTH2 = "oauth2"
AUTH_API_KEY = "api_key"


@dataclass(frozen=True, slots=True)
class EdchCredentials:
    """
    In-memory credential set for one tenant/facility.

    ``sender_id`` in the secret is optional metadata; the authoritative
    SenderID for transactions is ``Tenant.facility_license`` (resolved by auth).
    """

    username: str
    password: str
    mailbox_id: str | None = None
    api_key: str | None = None
    sender_id: str | None = None
    client_id: str | None = None
    client_secret: str | None = None
    endpoint: str | None = None
    auth_mode: str = AUTH_PASSWORD
    facility_name: str | None = None
    receiver_ids: dict[str, str] = field(default_factory=dict)
    raw: dict[str, Any] | None = None

    def __repr__(self) -> str:
        return (
            f"EdchCredentials(username={self.username!r}, password='***', "
            f"mailbox_id={self.mailbox_id!r}, "
            f"api_key={'***' if self.api_key else None}, "
            f"client_id={self.client_id!r}, "
            f"client_secret={'***' if self.client_secret else None}, "
            f"auth_mode={self.auth_mode!r}, sender_id={self.sender_id!r}, "
            f"endpoint={self.endpoint!r})"
        )

    __str__ = __repr__

    def receiver_id_for(self, payer_code: str) -> str | None:
        """LLD tenant_mappings.receiver_ids overlay (daman / enaya / sukoon)."""
        if not payer_code:
            return None
        key = payer_code.strip().lower()
        for stored, value in (self.receiver_ids or {}).items():
            if stored.strip().lower() == key:
                return (value or "").strip() or None
        return None


def _redact_mapping(value: Any) -> Any:
    if isinstance(value, dict):
        out = {}
        for k, v in value.items():
            if str(k).lower() in _SENSITIVE_KEYS or "secret" in str(k).lower() or "password" in str(k).lower():
                out[k] = "***"
            else:
                out[k] = _redact_mapping(v)
        return out
    if isinstance(value, list):
        return [_redact_mapping(v) for v in value]
    return value


def _first(*values: Any) -> str:
    for value in values:
        if value is None:
            continue
        text = str(value).strip()
        if text:
            return text
    return ""


def _env_key(environment: str) -> str:
    return (environment or "TEST").strip().lower()


def _is_lld_document(payload: dict[str, Any]) -> bool:
    return "environments" in payload or "tenant_mappings" in payload


def _env_block(payload: dict[str, Any], environment: str) -> dict[str, Any]:
    environments = payload.get("environments")
    if not isinstance(environments, dict):
        return {}
    key = _env_key(environment)
    block = environments.get(key) or environments.get(key.upper()) or environments.get("test")
    return block if isinstance(block, dict) else {}


def _mapping_for_tenant(
    payload: dict[str, Any],
    *,
    tenant_id: str,
    slug: str | None = None,
) -> dict[str, Any] | None:
    mappings = payload.get("tenant_mappings")
    if not isinstance(mappings, dict):
        return None
    for key in (tenant_id, slug or "", str(tenant_id).lower()):
        if key and key in mappings and isinstance(mappings[key], dict):
            return mappings[key]
    return None


def _facility_slice(
    mapping: dict[str, Any],
    *,
    sender_id: str | None,
) -> dict[str, Any]:
    facilities = mapping.get("facilities")
    if not isinstance(facilities, list) or not facilities:
        return mapping
    if sender_id:
        for item in facilities:
            if not isinstance(item, dict):
                continue
            mapped = _first(item.get("sender_id"), item.get("senderId"), item.get("SenderID"))
            if mapped == sender_id:
                return {**mapping, **item}
        raise EdchCredentialError(
            f"No facility credential set matches SenderID {sender_id!r} "
            "in tenant_mappings.facilities."
        )
    if len(facilities) == 1 and isinstance(facilities[0], dict):
        return {**mapping, **facilities[0]}
    raise EdchCredentialError(
        "Multi-facility tenant mapping requires SenderID (facility_license) "
        "to select the credential set."
    )


def _merged_facility_payload(
    document: dict[str, Any],
    *,
    tenant_id: str,
    environment: str,
    sender_id: str | None = None,
    slug: str | None = None,
) -> dict[str, Any]:
    """Collapse LLD bundled secret + legacy maps into one facility object."""
    if not isinstance(document, dict):
        raise EdchCredentialError("EDCH credential document must be a JSON object.")

    if _is_lld_document(document):
        env = _env_block(document, environment)
        mapping = _mapping_for_tenant(document, tenant_id=tenant_id, slug=slug) or {}
        facility = _facility_slice(mapping, sender_id=sender_id) if mapping else {}
        merged = {**env, **facility}
        if not merged:
            raise EdchCredentialError(
                f"EDCH LLD secret has no environment/tenant mapping for tenant {tenant_id!r}."
            )
        return merged

    if tenant_id in document and isinstance(document[tenant_id], dict):
        return document[tenant_id]
    if slug and slug in document and isinstance(document[slug], dict):
        return document[slug]
    if "username" in document or "client_id" in document or "edch_client_id" in document:
        return document
    raise EdchCredentialError(
        f"No EDCH credentials configured for tenant {tenant_id!r}."
    )


def credentials_from_payload(
    payload: dict[str, Any],
    *,
    secret_ref: str,
    environment: str = "TEST",
    tenant_id: str | None = None,
    sender_id: str | None = None,
    slug: str | None = None,
) -> EdchCredentials:
    if not isinstance(payload, dict):
        raise EdchCredentialError(
            f"EDCH credential secret {secret_ref!r} must be a JSON object."
        )
    if _is_lld_document(payload) or (
        tenant_id and tenant_id in payload and "username" not in payload
    ):
        if not tenant_id:
            raise EdchCredentialError(
                f"EDCH credential secret {secret_ref!r} is a multi-tenant document; "
                "tenant_id is required."
            )
        payload = _merged_facility_payload(
            payload,
            tenant_id=tenant_id,
            environment=environment,
            sender_id=sender_id,
            slug=slug,
        )

    username = _first(
        payload.get("username"),
        payload.get("edch_username"),
        payload.get("edch_client_id"),
        payload.get("client_id"),
    )
    password = _first(
        payload.get("password"),
        payload.get("edch_password"),
        payload.get("edch_client_secret"),
        payload.get("client_secret"),
    )
    client_id = _first(payload.get("client_id"), payload.get("edch_client_id"))
    client_secret = _first(payload.get("client_secret"), payload.get("edch_client_secret"))
    api_key = _first(payload.get("api_key"), payload.get("apiKey"), payload.get("edch_api_key"))
    mailbox = _first(payload.get("mailbox_id"), payload.get("mailboxId"), payload.get("dhpo_mailbox_id"))
    sender = _first(payload.get("sender_id"), payload.get("senderId"), payload.get("SenderID"))
    endpoint = _first(payload.get("endpoint"), payload.get("edch_endpoint"))
    receiver_ids = payload.get("receiver_ids") if isinstance(payload.get("receiver_ids"), dict) else {}
    facility_name = _first(payload.get("facility_name"))

    if client_id and client_secret:
        auth_mode = AUTH_OAUTH2
        username = username or client_id
        password = password or client_secret
    elif api_key and not password:
        auth_mode = AUTH_API_KEY
        username = username or "api-key"
        password = api_key
    else:
        auth_mode = AUTH_PASSWORD

    if auth_mode == AUTH_PASSWORD and (not username or not password):
        raise EdchCredentialError(
            f"EDCH credential secret {secret_ref!r} is missing required field "
            f"{'username' if not username else 'password'}."
        )
    if auth_mode == AUTH_OAUTH2 and (not client_id or not client_secret):
        raise EdchCredentialError(
            f"EDCH credential secret {secret_ref!r} is missing OAuth2 client_id/client_secret."
        )
    if auth_mode == AUTH_API_KEY and not api_key:
        raise EdchCredentialError(
            f"EDCH credential secret {secret_ref!r} is missing api_key."
        )

    return EdchCredentials(
        username=username,
        password=password,
        mailbox_id=mailbox or None,
        api_key=api_key or None,
        sender_id=sender or None,
        client_id=client_id or None,
        client_secret=client_secret or None,
        endpoint=endpoint or None,
        auth_mode=auth_mode,
        facility_name=facility_name or None,
        receiver_ids={str(k): str(v) for k, v in receiver_ids.items() if v},
        raw=_redact_mapping(payload) if isinstance(payload, dict) else None,
    )


class CredentialProvider(Protocol):
    def get_for_tenant(
        self,
        tenant_id: str,
        *,
        sender_id: str | None = None,
        slug: str | None = None,
    ) -> EdchCredentials: ...


class StaticCredentialProvider:
    """Dict-backed provider for unit tests and local development."""

    def __init__(self, mapping: dict[str, Any], *, environment: str = "TEST"):
        self._mapping = mapping if isinstance(mapping, dict) else {}
        self._environment = environment

    def get_for_tenant(
        self,
        tenant_id: str,
        *,
        sender_id: str | None = None,
        slug: str | None = None,
    ) -> EdchCredentials:
        key = str(tenant_id)
        try:
            slice_ = _merged_facility_payload(
                self._mapping,
                tenant_id=key,
                environment=self._environment,
                sender_id=sender_id,
                slug=slug,
            )
        except EdchCredentialError:
            raise
        return credentials_from_payload(
            slice_,
            secret_ref=f"local:{key}",
            environment=self._environment,
            tenant_id=key,
            sender_id=sender_id,
            slug=slug,
        )


class SecretsManagerCredentialProvider:
    """
    Fetch per-tenant EDCH credentials from AWS Secrets Manager.

    Secret name: ``EdchSettings.secret_name_template`` (default
    ``medexa/{environment}/edch/{tenant_id}``). Templates without
    ``{tenant_id}`` load a shared LLD document once, then slice.
    """

    def __init__(self, edch_settings: EdchSettings | None = None, client: Any | None = None):
        self._settings = edch_settings or get_edch_settings()
        self._client = client
        self._cache: dict[str, tuple[float, EdchCredentials]] = {}
        self._doc_cache: dict[str, tuple[float, dict[str, Any]]] = {}
        self._lock = threading.Lock()

    def _sm_client(self) -> Any:
        if self._client is not None:
            return self._client
        try:
            import boto3
        except ImportError as exc:
            raise EdchCredentialError(
                "boto3 is required to load EDCH credentials from Secrets Manager. "
                "Install boto3 or enable EDCH_USE_LOCAL_CREDENTIALS for non-prod."
            ) from exc
        self._client = boto3.client("secretsmanager", region_name=self._settings.aws_region)
        return self._client

    def _load_document(self, secret_name: str) -> dict[str, Any]:
        now = time.monotonic()
        with self._lock:
            cached = self._doc_cache.get(secret_name)
            if cached and cached[0] > now:
                return cached[1]
        try:
            response = self._sm_client().get_secret_value(SecretId=secret_name)
        except EdchCredentialError:
            raise
        except Exception:
            logger.warning(
                "Failed to load EDCH credentials from Secrets Manager",
                extra={"secret_name": secret_name},
            )
            raise EdchCredentialError(
                f"Unable to load EDCH credentials (secret {secret_name!r})."
            ) from None

        secret_string = response.get("SecretString")
        if not secret_string:
            raise EdchCredentialError(
                f"EDCH secret {secret_name!r} has no SecretString payload."
            )
        try:
            payload = json.loads(secret_string)
        except json.JSONDecodeError as exc:
            raise EdchCredentialError(
                f"EDCH secret {secret_name!r} is not valid JSON."
            ) from exc
        if not isinstance(payload, dict):
            raise EdchCredentialError(
                f"EDCH secret {secret_name!r} must be a JSON object."
            )
        ttl = max(0, int(self._settings.credential_cache_ttl_seconds))
        with self._lock:
            self._doc_cache[secret_name] = (now + ttl, payload)
        return payload

    def get_for_tenant(
        self,
        tenant_id: str,
        *,
        sender_id: str | None = None,
        slug: str | None = None,
    ) -> EdchCredentials:
        tenant_key = str(tenant_id)
        cache_key = f"{tenant_key}:{sender_id or ''}"
        now = time.monotonic()
        with self._lock:
            cached = self._cache.get(cache_key)
            if cached and cached[0] > now:
                return cached[1]

        secret_name = self._settings.secret_name_for_tenant(tenant_key)
        payload = self._load_document(secret_name)
        creds = credentials_from_payload(
            payload,
            secret_ref=secret_name,
            environment=self._settings.environment,
            tenant_id=tenant_key,
            sender_id=sender_id,
            slug=slug,
        )
        ttl = max(0, int(self._settings.credential_cache_ttl_seconds))
        with self._lock:
            self._cache[cache_key] = (now + ttl, creds)
        return creds

    def clear_cache(self) -> None:
        with self._lock:
            self._cache.clear()
            self._doc_cache.clear()


def get_credential_provider(
    edch_settings: EdchSettings | None = None,
) -> CredentialProvider:
    cfg = edch_settings or get_edch_settings()
    if cfg.use_local_credentials:
        if not cfg.local_credentials_json.strip():
            raise EdchCredentialError(
                "EDCH_USE_LOCAL_CREDENTIALS is set but EDCH_LOCAL_CREDENTIALS_JSON is empty."
            )
        try:
            mapping = json.loads(cfg.local_credentials_json)
        except json.JSONDecodeError as exc:
            raise EdchCredentialError(
                "EDCH_LOCAL_CREDENTIALS_JSON must be valid JSON "
                "(tenant map or LLD environments/tenant_mappings document)."
            ) from exc
        if not isinstance(mapping, dict):
            raise EdchCredentialError(
                "EDCH_LOCAL_CREDENTIALS_JSON must be a JSON object."
            )
        return StaticCredentialProvider(mapping, environment=cfg.environment)
    return SecretsManagerCredentialProvider(edch_settings=cfg)
