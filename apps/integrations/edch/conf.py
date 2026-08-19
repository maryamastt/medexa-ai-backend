"""
EDCH connection settings (WP-42).

Non-secret configuration only. Facility credentials come from Secrets Manager
(or an injectable local provider in non-prod) — never from these settings.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field

from django.conf import settings

from apps.integrations.edch.exceptions import EdchConfigurationError

VALID_ENVIRONMENTS = frozenset({"TEST", "PRODUCTION"})
VALID_ELIGIBILITY_DISPATCH_MODES = frozenset({"queued", "realtime"})
VALID_SIGNING_MODES = frozenset({"kms", "edch_signs", "local"})
VALID_INBOUND_MODES = frozenset({"poll", "webhook", "both"})
VALID_OUTBOUND_QUEUE_MODES = frozenset({"celery", "sqs", "inline"})
SQS_QUEUE_PURPOSES = ("submission", "status-poll", "remittance", "appeal-gen")


@dataclass(frozen=True, slots=True)
class EdchSettings:
    """Per-environment EDCH endpoint and runtime knobs (LLD §8.6 / §11.8)."""

    base_url: str
    environment: str  # TEST | PRODUCTION → DispositionFlag for later WPs
    aws_region: str
    secret_name_template: str
    connect_timeout_seconds: float
    read_timeout_seconds: float
    credential_cache_ttl_seconds: int
    session_refresh_skew_seconds: int
    health_path: str
    # Dev/test only: JSON map tenant_id → credential object. Empty in prod.
    local_credentials_json: str
    use_local_credentials: bool
    # confirm-with-EDCH: real-time eligibility vs batch queue (SOW WP-43).
    eligibility_dispatch_mode: str
    # WP-50: kms (Medexa signs) | edch_signs (verify only) | local (tests).
    signing_mode: str
    signing_algorithm: str
    signing_expiry_alarm_days: int
    # Dev/test: directory of `{slug}.key.pem` files. Empty in production.
    local_signing_keys_dir: str
    # WP-49 SOAP / poll / webhook (non-secret). HMAC secret is not stored here.
    soap_path: str
    soap_namespace: str
    soap_action_upload: str
    soap_action_get_new: str
    soap_action_set_downloaded: str
    soap_action_search: str
    soap_action_download: str
    inbound_mode: str
    webhook_hmac_configured: bool
    webhook_max_bytes: int
    ra_poll_lookback_days: int
    # WP-49: celery (default) | sqs (boto3 when URLs set) | inline (tests)
    outbound_queue_mode: str
    sqs_queue_urls: dict[str, str] = field(default_factory=dict)

    def sqs_url_for(self, purpose: str) -> str:
        return (self.sqs_queue_urls.get(purpose) or "").strip()

    @property
    def disposition_flag(self) -> str:
        return self.environment

    def soap_endpoint(self) -> str:
        path = (self.soap_path or "").strip()
        if not path:
            return self.base_url
        return f"{self.base_url}/{path.lstrip('/')}"

    def secret_name_for_tenant(self, tenant_id: str) -> str:
        try:
            return self.secret_name_template.format(
                environment=self.environment.lower(),
                tenant_id=str(tenant_id),
            )
        except KeyError:
            try:
                return self.secret_name_template.format(
                    environment=self.environment.lower()
                )
            except (KeyError, IndexError, ValueError) as exc:
                raise EdchConfigurationError(
                    "EDCH_SECRET_NAME_TEMPLATE is invalid; expected placeholders "
                    "like medexa/{environment}/edch/{tenant_id}."
                ) from exc
        except (IndexError, ValueError) as exc:
            raise EdchConfigurationError(
                "EDCH_SECRET_NAME_TEMPLATE is invalid; expected placeholders "
                "like medexa/{environment}/edch/{tenant_id}."
            ) from exc


def get_edch_settings() -> EdchSettings:
    environment = str(getattr(settings, "EDCH_ENVIRONMENT", "TEST") or "TEST").upper()
    if environment not in VALID_ENVIRONMENTS:
        raise EdchConfigurationError(
            f"EDCH_ENVIRONMENT must be TEST or PRODUCTION, got {environment!r}."
        )

    base_url = (getattr(settings, "EDCH_BASE_URL", "") or "").rstrip("/")
    if not base_url:
        raise EdchConfigurationError(
            "EDCH_BASE_URL is required (non-secret endpoint configuration)."
        )

    template = getattr(
        settings,
        "EDCH_SECRET_NAME_TEMPLATE",
        "medexa/{environment}/edch/{tenant_id}",
    )
    use_local = bool(getattr(settings, "EDCH_USE_LOCAL_CREDENTIALS", False))
    local_json = getattr(settings, "EDCH_LOCAL_CREDENTIALS_JSON", "") or ""

    if not use_local and environment == "PRODUCTION" and local_json:
        raise EdchConfigurationError(
            "EDCH_LOCAL_CREDENTIALS_JSON must not be set when "
            "EDCH_ENVIRONMENT=PRODUCTION (LLD §9.6 / §11.8)."
        )

    dispatch_mode = str(
        getattr(settings, "EDCH_ELIGIBILITY_DISPATCH_MODE", "queued") or "queued"
    ).lower()
    if dispatch_mode not in VALID_ELIGIBILITY_DISPATCH_MODES:
        raise EdchConfigurationError(
            "EDCH_ELIGIBILITY_DISPATCH_MODE must be 'queued' or 'realtime' "
            f"(confirm-with-EDCH real-time vs batch), got {dispatch_mode!r}."
        )

    signing_mode = str(getattr(settings, "EDCH_SIGNING_MODE", "kms") or "kms").lower()
    if signing_mode not in VALID_SIGNING_MODES:
        raise EdchConfigurationError(
            "EDCH_SIGNING_MODE must be 'kms', 'edch_signs', or 'local', "
            f"got {signing_mode!r}."
        )
    if environment == "PRODUCTION" and signing_mode == "local":
        raise EdchConfigurationError(
            "EDCH_SIGNING_MODE=local is not allowed in PRODUCTION (WP-50)."
        )

    return EdchSettings(
        base_url=base_url,
        environment=environment,
        aws_region=str(getattr(settings, "EDCH_AWS_REGION", "me-central-1")),
        secret_name_template=str(template),
        connect_timeout_seconds=float(
            getattr(settings, "EDCH_CONNECT_TIMEOUT_SECONDS", 5.0)
        ),
        read_timeout_seconds=float(getattr(settings, "EDCH_READ_TIMEOUT_SECONDS", 30.0)),
        credential_cache_ttl_seconds=int(
            getattr(settings, "EDCH_CREDENTIAL_CACHE_TTL_SECONDS", 300)
        ),
        session_refresh_skew_seconds=int(
            getattr(settings, "EDCH_SESSION_REFRESH_SKEW_SECONDS", 60)
        ),
        health_path=str(getattr(settings, "EDCH_HEALTH_PATH", "") or ""),
        local_credentials_json=local_json,
        use_local_credentials=use_local,
        eligibility_dispatch_mode=dispatch_mode,
        signing_mode=signing_mode,
        signing_algorithm=str(
            getattr(
                settings,
                "EDCH_SIGNING_ALGORITHM",
                "RSASSA_PKCS1_V1_5_SHA_256",
            )
        ),
        signing_expiry_alarm_days=int(
            getattr(settings, "EDCH_SIGNING_EXPIRY_ALARM_DAYS", 30)
        ),
        local_signing_keys_dir=str(
            getattr(settings, "EDCH_LOCAL_SIGNING_KEYS_DIR", "") or ""
        ),
        soap_path=str(getattr(settings, "EDCH_SOAP_PATH", "") or ""),
        soap_namespace=str(
            getattr(settings, "EDCH_SOAP_NAMESPACE", "http://www.eclaimlink.ae/")
            or "http://www.eclaimlink.ae/"
        ),
        soap_action_upload=str(
            getattr(
                settings,
                "EDCH_SOAP_ACTION_UPLOAD",
                "http://www.eclaimlink.ae/UploadTransaction",
            )
        ),
        soap_action_get_new=str(
            getattr(
                settings,
                "EDCH_SOAP_ACTION_GET_NEW",
                "http://www.eclaimlink.ae/GetNewTransactions",
            )
        ),
        soap_action_set_downloaded=str(
            getattr(
                settings,
                "EDCH_SOAP_ACTION_SET_DOWNLOADED",
                "http://www.eclaimlink.ae/SetTransactionDownloaded",
            )
        ),
        soap_action_search=str(
            getattr(
                settings,
                "EDCH_SOAP_ACTION_SEARCH",
                "http://www.eclaimlink.ae/SearchTransactions",
            )
        ),
        soap_action_download=str(
            getattr(
                settings,
                "EDCH_SOAP_ACTION_DOWNLOAD",
                "http://www.eclaimlink.ae/DownloadTransaction",
            )
        ),
        inbound_mode=_inbound_mode(),
        webhook_hmac_configured=bool(
            (getattr(settings, "EDCH_WEBHOOK_HMAC_SECRET", "") or "").strip()
        ),
        webhook_max_bytes=int(
            getattr(settings, "EDCH_WEBHOOK_MAX_BYTES", 6 * 1024 * 1024)
        ),
        ra_poll_lookback_days=int(
            getattr(settings, "EDCH_RA_POLL_LOOKBACK_DAYS", 45)
        ),
        outbound_queue_mode=_outbound_queue_mode(),
        sqs_queue_urls=_sqs_queue_urls(),
    )


def _inbound_mode() -> str:
    mode = str(getattr(settings, "EDCH_INBOUND_MODE", "both") or "both").lower()
    if mode not in VALID_INBOUND_MODES:
        raise EdchConfigurationError(
            "EDCH_INBOUND_MODE must be 'poll', 'webhook', or 'both', "
            f"got {mode!r}."
        )
    return mode


def _outbound_queue_mode() -> str:
    mode = str(
        getattr(settings, "EDCH_OUTBOUND_QUEUE_MODE", "celery") or "celery"
    ).lower()
    if mode not in VALID_OUTBOUND_QUEUE_MODES:
        raise EdchConfigurationError(
            "EDCH_OUTBOUND_QUEUE_MODE must be 'celery', 'sqs', or 'inline', "
            f"got {mode!r}."
        )
    return mode


def _sqs_queue_urls() -> dict[str, str]:
    urls: dict[str, str] = {}
    raw = getattr(settings, "EDCH_SQS_QUEUE_URLS_JSON", "") or ""
    if raw.strip():
        try:
            parsed = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise EdchConfigurationError(
                "EDCH_SQS_QUEUE_URLS_JSON is not valid JSON."
            ) from exc
        if not isinstance(parsed, dict):
            raise EdchConfigurationError(
                "EDCH_SQS_QUEUE_URLS_JSON must be an object of purpose → URL."
            )
        urls = {str(key): str(value).strip() for key, value in parsed.items() if value}

    env_keys = {
        "submission": "EDCH_SQS_SUBMISSION_URL",
        "status-poll": "EDCH_SQS_STATUS_POLL_URL",
        "remittance": "EDCH_SQS_REMITTANCE_URL",
        "appeal-gen": "EDCH_SQS_APPEAL_GEN_URL",
    }
    for purpose, attr in env_keys.items():
        value = (getattr(settings, attr, "") or "").strip()
        if value:
            urls[purpose] = value
    return {key: value for key, value in urls.items() if value}
