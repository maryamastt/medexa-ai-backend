from pathlib import Path
import os
import sys

from dotenv import load_dotenv

load_dotenv()

BASE_DIR = Path(__file__).resolve().parent.parent

SECRET_KEY = os.getenv("DJANGO_SECRET_KEY", "dev-insecure-change-me")
DEBUG = os.getenv("DJANGO_DEBUG", "True").lower() in ("1", "true", "yes")
DEPLOYMENT_ENVIRONMENT = os.getenv("DEPLOYMENT_ENVIRONMENT", "development").strip().lower()
ELIGIBILITY_ENABLE_MOCK_SCENARIOS = os.getenv("ELIGIBILITY_ENABLE_MOCK_SCENARIOS", "false").lower() in ("1", "true", "yes")
ELIGIBILITY_QA_MODE = os.getenv("ELIGIBILITY_QA_MODE", "false").lower() in ("1", "true", "yes")
ALLOWED_HOSTS = [
    h.strip()
    for h in os.getenv("DJANGO_ALLOWED_HOSTS", "localhost,127.0.0.1").split(",")
    if h.strip()
]

INSTALLED_APPS = [
    "django.contrib.admin",
    "django.contrib.auth",
    "django.contrib.contenttypes",
    "django.contrib.sessions",
    "django.contrib.messages",
    "django.contrib.staticfiles",
    "corsheaders",
    "django_filters",
    "rest_framework",
    "drf_spectacular",
    # Shared schema primitives (§3.1)
    "apps.common.apps.CommonConfig",
    # Domain apps (finalDatabaseStruct.txt)
    "apps.accounts.apps.AccountsConfig",
    "apps.encounters",
    "apps.claims",
    "apps.agents",
    "apps.eligibility.apps.EligibilityConfig",
    "apps.preauth",
    "apps.rules.apps.RulesConfig",
    "apps.rag",
    "apps.audit",
    "apps.documents",
    "apps.integrations",
    "apps.claim_submission",
    "apps.reconciliation",
    "apps.denials",
    "apps.analytics",
    # Group D — canonical FHIR R4 resource models (Medexa-GROUP-D-CANONICAL-FHIR-REFERENCE.md).
    "apps.group_d.apps.GroupDConfig",
    # Ambient listening models deleted in schema conformance (Clinical Front Door replaces them).
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "apps.common.middleware.TenantContextMiddleware",
    "corsheaders.middleware.CorsMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"
ASGI_APPLICATION = "config.asgi.application"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [],
        "APP_DIRS": True,
        "OPTIONS": {
            "context_processors": [
                "django.template.context_processors.request",
                "django.contrib.auth.context_processors.auth",
                "django.contrib.messages.context_processors.messages",
            ],
        },
    },
]

# Schema requires Postgres (UUID, jsonb, citext, ENUMs, RLS, pgvector).
# DATABASE_URL is the restricted, RLS-bound `medexa_app` role the running app
# uses for everything else. DDL commands need real schema privileges that role
# deliberately doesn't have (§3.8.3 — the tenant-facing role is not the
# migration/ops role), so MIGRATOR_DATABASE_URL (superuser) is used instead
# when one of those commands is what's actually running.
_MIGRATION_COMMANDS = {
    "migrate", "makemigrations", "sqlmigrate", "showmigrations", "dbshell",
    "seed_dictionaries", "seed_rcm_demo", "seed_recon_demo", "seed_preauth_demo", "seed_baseline_rules",
}
if len(sys.argv) > 1 and sys.argv[1] in _MIGRATION_COMMANDS and os.getenv("MIGRATOR_DATABASE_URL"):
    _DATABASE_URL = os.getenv("MIGRATOR_DATABASE_URL")
else:
    _DATABASE_URL = os.getenv("DATABASE_URL", "postgres://medexa:medexa@localhost:5432/medexa")
if not _DATABASE_URL.startswith("postgres"):
    raise RuntimeError(
        "DATABASE_URL must be a postgres:// connection. "
        "SQLite is no longer supported (finalDatabaseStruct.txt)."
    )

import urllib.parse as _url

_u = _url.urlparse(_DATABASE_URL)
_qs = dict(_url.parse_qsl(_u.query))
_db_name = _u.path.lstrip("/").split("?")[0] or "postgres"
_db_config = {
    "ENGINE": "django.db.backends.postgresql",
    "NAME": _db_name,
    "USER": _url.unquote(_u.username or ""),
    "PASSWORD": _url.unquote(_u.password or ""),
    "HOST": _u.hostname or "localhost",
    "PORT": _u.port or 5432,
}
# Local Postgres often has no TLS; hosted (Supabase) typically requires it.
_sslmode = _qs.get("sslmode", "prefer")
# Hosted Postgres (Supabase's direct-connection host) often resolves to an
# IPv6 address; over some ISP/Windows IPv6 paths (e.g. Teredo/6to4 tunnels)
# an idle-for-a-few-minutes socket gets silently reset by an intermediate hop
# with its own short idle timeout, long before libpq's own default TCP
# keepalive would ever notice (Windows' OS default keepalive idle is ~2
# hours). Long test runs (which sit on one connection for many minutes)
# reliably surface this as `OperationalError: server closed the connection
# unexpectedly` partway through. Forcing aggressive keepalives makes libpq
# refresh the path every 30s — before any intermediate hop's own idle
# timeout can fire — and, if the link really is dead, fail fast instead of
# hanging until a hard reset. Override via DB_CONNECT_TIMEOUT / DB_KEEPALIVES_*
# env vars if a given network needs different values; set DB_KEEPALIVES=0 to
# fall back to the OS default (e.g. on a host where this is known-stable).
_db_config["OPTIONS"] = {
    "sslmode": _sslmode,
    "connect_timeout": int(os.getenv("DB_CONNECT_TIMEOUT", "10")),
    "keepalives": int(os.getenv("DB_KEEPALIVES", "1")),
    "keepalives_idle": int(os.getenv("DB_KEEPALIVES_IDLE", "30")),
    "keepalives_interval": int(os.getenv("DB_KEEPALIVES_INTERVAL", "10")),
    "keepalives_count": int(os.getenv("DB_KEEPALIVES_COUNT", "5")),
}
# Detect and transparently replace a connection that died between reuses
# (e.g. the network blip above) instead of letting Django hand out a
# connection object it thinks is still good and cascading that single drop
# into every subsequent request/test in the process.
_db_config["CONN_HEALTH_CHECKS"] = True
# `manage.py test` needs CREATEDB, which neither the RLS-bound app role nor the
# hosted Supabase role has (§3.8.3). Opt-in escape hatch for restricted envs:
# point TEST.NAME at an existing DB the connecting role can already write to
# (e.g. local dev Postgres) and run with --keepdb so Django reuses it instead
# of trying to CREATE DATABASE.
_test_db_name = os.getenv("TEST_DATABASE_NAME")
if _test_db_name:
    _db_config["TEST"] = {"NAME": _test_db_name}
DATABASES = {"default": _db_config}

# PHI envelope encryption (Fernet). Override via ENCRYPTION_KEY / HMAC_KEY.
ENCRYPTION_KEY = os.getenv("ENCRYPTION_KEY", "")
HMAC_KEY = os.getenv("HMAC_KEY", "")
EMBEDDING_DIMENSIONS = int(os.getenv("EMBEDDING_DIMENSIONS", "1024"))

AUTH_PASSWORD_VALIDATORS = [
    {"NAME": "django.contrib.auth.password_validation.UserAttributeSimilarityValidator"},
    {"NAME": "django.contrib.auth.password_validation.MinimumLengthValidator"},
    {"NAME": "django.contrib.auth.password_validation.CommonPasswordValidator"},
    {"NAME": "django.contrib.auth.password_validation.NumericPasswordValidator"},
]

LANGUAGE_CODE = "en-us"
TIME_ZONE = "Asia/Dubai"
USE_I18N = True
USE_TZ = True

STATIC_URL = "static/"
STATIC_ROOT = BASE_DIR / "staticfiles"
MEDIA_URL = "media/"
MEDIA_ROOT = BASE_DIR / "media"
DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
AUTH_USER_MODEL = "accounts.AppUser"

# app_user.email is only unique per-tenant (UNIQUE(tenant_id, email), §3.3.1), not
# globally — Django's static check assumes a global-unique USERNAME_FIELD, which
# doesn't hold for this multi-tenant model. The composite DB constraint is the
# real enforcement.
SILENCED_SYSTEM_CHECKS = ["auth.E003"]

CORS_ALLOWED_ORIGINS = [
    o.strip()
    for o in os.getenv(
        "CORS_ALLOWED_ORIGINS",
        "http://localhost:3000,http://127.0.0.1:3000,https://medexa-fe-ast-team-ryvg.vercel.app,https://ijaza-fe.vercel.app",
    ).split(",")
    if o.strip()
]
CORS_ALLOWED_ORIGIN_REGEXES = [
    r"^https://.*\.vercel\.app$",
    r"^https://.*\.hf\.space$",
]
CORS_ALLOW_ALL_ORIGINS = os.getenv("CORS_ALLOW_ALL_ORIGINS", "True").lower() in ("1", "true", "yes")
CORS_ALLOW_CREDENTIALS = True

# Cognito (ijaza-fe login)
COGNITO_REGION = os.getenv("COGNITO_REGION", "me-central-1")
COGNITO_USER_POOL_ID = os.getenv("COGNITO_USER_POOL_ID", "")
COGNITO_APP_CLIENT_ID = os.getenv("COGNITO_APP_CLIENT_ID", "")
COGNITO_CLIENT_ID = os.getenv("COGNITO_CLIENT_ID", COGNITO_APP_CLIENT_ID)
COGNITO_APP_CLIENT_ID = COGNITO_CLIENT_ID
COGNITO_ALLOWED_TOKEN_USES = frozenset(value.strip().lower() for value in os.getenv("COGNITO_ALLOWED_TOKEN_USES", "access").split(",") if value.strip())
COGNITO_JWKS_CACHE_SECONDS = max(60, int(os.getenv("COGNITO_JWKS_CACHE_SECONDS", "300")))
JWT_SIGNING_SECRET = os.getenv("JWT_SIGNING_SECRET", "")

# Require JWT when Cognito or JWT_SIGNING_SECRET is configured
_AUTH_CONFIGURED = bool(COGNITO_USER_POOL_ID and COGNITO_APP_CLIENT_ID) or bool(
    JWT_SIGNING_SECRET
)
AUTH_REQUIRED = os.getenv(
    "AUTH_REQUIRED",
    "True" if _AUTH_CONFIGURED else "False",
).lower() in ("1", "true", "yes")

# Server-owned identity for the existing frontend mock-auth mode. The browser
# never supplies tenant ownership; these values must identify a pre-seeded user.
MOCK_AUTH_TENANT_SLUG = os.getenv("MOCK_AUTH_TENANT_SLUG", "eligibility-qa").strip()
MOCK_AUTH_USER_EMAIL = os.getenv(
    "MOCK_AUTH_USER_EMAIL", "eligibility.qa@medexa.local"
).strip().lower()

REST_FRAMEWORK = {
    "EXCEPTION_HANDLER": "config.exceptions.api_exception_handler",
    "DEFAULT_AUTHENTICATION_CLASSES": [
        "apps.accounts.authentication.CognitoJWTAuthentication",
    ],
    "DEFAULT_PERMISSION_CLASSES": [
        "rest_framework.permissions.IsAuthenticated"
        if AUTH_REQUIRED
        else "rest_framework.permissions.AllowAny",
    ],
    "DEFAULT_FILTER_BACKENDS": [
        "django_filters.rest_framework.DjangoFilterBackend",
        "rest_framework.filters.SearchFilter",
        "rest_framework.filters.OrderingFilter",
    ],
    "DEFAULT_PAGINATION_CLASS": "rest_framework.pagination.PageNumberPagination",
    "PAGE_SIZE": 25,
    "DEFAULT_SCHEMA_CLASS": "drf_spectacular.openapi.AutoSchema",
}

SPECTACULAR_SETTINGS = {
    "TITLE": "Medexa API — ijaza-fe",
    "DESCRIPTION": (
        "API for https://ijaza-fe.vercel.app\n\n"
        "Auth:\n"
        "- POST /api/auth/signup/ — Create workspace (full name, org, email, password)\n"
        "- GET /api/auth/me/ — Current user\n"
        "- Bearer Cognito/JWT on other routes\n\n"
        "Phase 1 resources:\n"
        "1. Organizations (incl. emirate)\n"
        "2. Facilities\n"
        "3. Patients\n"
        "4. Encounters (transcript + ICD10/CPT)\n"
    ),
    "VERSION": "1.0.0",
    "SERVE_INCLUDE_SCHEMA": False,
    "SERVE_PERMISSIONS": ["rest_framework.permissions.AllowAny"],
    "COMPONENT_SPLIT_REQUEST": True,
    **(
        {
            "SECURITY": [{"BearerAuth": []}],
            "APPEND_COMPONENTS": {
                "securitySchemes": {
                    "BearerAuth": {
                        "type": "http",
                        "scheme": "bearer",
                        "bearerFormat": "JWT",
                    }
                }
            },
        }
        if AUTH_REQUIRED
        else {"SECURITY": [{"BearerAuth": []}]}
    ),
    "TAGS": [
        {"name": "auth", "description": "Signup / signin / me"},
        {"name": "organization", "description": "Tenancy: organization → facility"},
        {"name": "patient", "description": "Patients under facility"},
        {"name": "encounter", "description": "Encounters, codes, attestation"},
        {"name": "claim", "description": "Claims and claim lines"},
        {"name": "eligibility", "description": "Eligibility agent"},
        {"name": "preauth", "description": "Pre-auth agent"},
        {"name": "inbox", "description": "Work queue inbox items"},
        {"name": "submission", "description": "Claim submission agent (rules stub)"},
        {"name": "reconciliation", "description": "Reconciliation agent (rules + optional Groq)"},
        {"name": "denial", "description": "Denial agent (rules stub)"},
        {"name": "agent", "description": "Agent catalog, runs, reviews, divergences"},
        {"name": "payer", "description": "Payer catalog"},
        {"name": "rule", "description": "Rules engine (layers × steps)"},
        {"name": "rag", "description": "Knowledge documents"},
        {"name": "document", "description": "Attachments"},
        {"name": "audit", "description": "Audit log (read-only)"},
        {"name": "ambient", "description": "Ambient listening (audio, transcripts, facts, coding)"},
    ],
}

CELERY_BROKER_URL = os.getenv("CELERY_BROKER_URL", "redis://localhost:6379/0")
CELERY_RESULT_BACKEND = os.getenv("CELERY_RESULT_BACKEND", "redis://localhost:6379/0")
CELERY_TASK_TRACK_STARTED = True
CELERY_ACCEPT_CONTENT = ["json"]
CELERY_TASK_SERIALIZER = "json"
CELERY_RESULT_SERIALIZER = "json"
CELERY_TIMEZONE = TIME_ZONE

LLM_BASE_URL = os.getenv("LLM_BASE_URL", "http://localhost:11434/v1")
LLM_MODEL = os.getenv("LLM_MODEL", "llama3.1")
LLM_API_KEY = os.getenv("LLM_API_KEY", "")
# Test LLM for RCM agents (recon first). Empty key → deterministic path only.
GROQ_API_KEY = os.getenv("GROQ_API_KEY", "")
GROQ_MODEL = os.getenv("GROQ_MODEL", "allam-2-7b")
EMBEDDING_MODEL = os.getenv("EMBEDDING_MODEL", "sentence-transformers/all-MiniLM-L6-v2")

# Provider-neutral Eligibility boundaries. Mock defaults are offline and deterministic.
PAYER_PROVIDER = os.getenv("PAYER_PROVIDER", "mock").strip().lower()
PAYER_GATEWAY_CLASS = os.getenv("PAYER_GATEWAY_CLASS", "").strip()
MODEL_PROVIDER = os.getenv("MODEL_PROVIDER", "mock").strip().lower()
MODEL_GATEWAY_CLASS = os.getenv("MODEL_GATEWAY_CLASS", "").strip()
MODEL_GATEWAY_MAX_OUTPUT_TOKENS = min(int(os.getenv("MODEL_GATEWAY_MAX_OUTPUT_TOKENS", "250")), 250)
MODEL_GATEWAY_TIMEOUT_SECONDS = int(os.getenv("MODEL_GATEWAY_TIMEOUT_SECONDS", "10"))
BEDROCK_REGION = os.getenv("BEDROCK_REGION", "").strip()
BEDROCK_MODEL_ID = os.getenv("BEDROCK_MODEL_ID", "").strip()
BEDROCK_ALLOWED_REGIONS = tuple(value.strip() for value in os.getenv("BEDROCK_ALLOWED_REGIONS", "me-central-1").split(",") if value.strip())
BEDROCK_REQUIRE_IN_REGION = os.getenv("BEDROCK_REQUIRE_IN_REGION", "true").lower() == "true"
BEDROCK_ALLOW_CROSS_REGION = os.getenv("BEDROCK_ALLOW_CROSS_REGION", "false").lower() == "true"
BEDROCK_GUARDRAIL_ID = os.getenv("BEDROCK_GUARDRAIL_ID", "").strip()
BEDROCK_GUARDRAIL_VERSION = os.getenv("BEDROCK_GUARDRAIL_VERSION", "").strip()
BEDROCK_TIMEOUT_SECONDS = int(os.getenv("BEDROCK_TIMEOUT_SECONDS", "10"))
BEDROCK_MAX_ATTEMPTS = max(1, int(os.getenv("BEDROCK_MAX_ATTEMPTS", "2")))
ELIGIBILITY_CLASSIFICATION_MODEL_ID = os.getenv("ELIGIBILITY_CLASSIFICATION_MODEL_ID", "").strip()
ELIGIBILITY_EXPLANATION_MODEL_ID = os.getenv("ELIGIBILITY_EXPLANATION_MODEL_ID", "").strip()
ELIGIBILITY_REASONING_PROMPT_VERSION = os.getenv("ELIGIBILITY_REASONING_PROMPT_VERSION", "eligibility-reasoning-v1").strip()
WORKFLOW_PROVIDER = os.getenv("WORKFLOW_PROVIDER", "local").strip().lower()
WORKFLOW_ORCHESTRATOR_CLASS = os.getenv("WORKFLOW_ORCHESTRATOR_CLASS", "").strip()
EVENT_PROVIDER = os.getenv("EVENT_PROVIDER", "noop").strip().lower()
EVENT_PUBLISHER_CLASS = os.getenv("EVENT_PUBLISHER_CLASS", "").strip()

# EDCH/DHPO adapter. These environment values must be surfaced as Django
# settings because the adapter deliberately reads configuration from settings.
EDCH_ENVIRONMENT = os.getenv("EDCH_ENVIRONMENT", "TEST").strip().upper()
EDCH_BASE_URL = os.getenv("EDCH_BASE_URL", "").strip()
EDCH_SECRET_NAME_TEMPLATE = os.getenv(
    "EDCH_SECRET_NAME_TEMPLATE", "medexa/{environment}/edch/{tenant_id}"
).strip()
EDCH_USE_LOCAL_CREDENTIALS = os.getenv(
    "EDCH_USE_LOCAL_CREDENTIALS", "false"
).lower() in ("1", "true", "yes")
EDCH_LOCAL_CREDENTIALS_JSON = os.getenv("EDCH_LOCAL_CREDENTIALS_JSON", "")
EDCH_ELIGIBILITY_DISPATCH_MODE = os.getenv(
    "EDCH_ELIGIBILITY_DISPATCH_MODE", "queued"
).strip().lower()
EDCH_SIGNING_MODE = os.getenv("EDCH_SIGNING_MODE", "kms").strip().lower()
EDCH_AWS_REGION = os.getenv("EDCH_AWS_REGION", "me-central-1").strip()
EDCH_CONNECT_TIMEOUT_SECONDS = float(os.getenv("EDCH_CONNECT_TIMEOUT_SECONDS", "5"))
EDCH_READ_TIMEOUT_SECONDS = float(os.getenv("EDCH_READ_TIMEOUT_SECONDS", "30"))
EDCH_CREDENTIAL_CACHE_TTL_SECONDS = int(
    os.getenv("EDCH_CREDENTIAL_CACHE_TTL_SECONDS", "300")
)
EDCH_SESSION_REFRESH_SKEW_SECONDS = int(
    os.getenv("EDCH_SESSION_REFRESH_SKEW_SECONDS", "60")
)
EDCH_HEALTH_PATH = os.getenv("EDCH_HEALTH_PATH", "").strip()
EDCH_SIGNING_ALGORITHM = os.getenv(
    "EDCH_SIGNING_ALGORITHM", "RSASSA_PKCS1_V1_5_SHA_256"
).strip()
EDCH_SIGNING_EXPIRY_ALARM_DAYS = int(
    os.getenv("EDCH_SIGNING_EXPIRY_ALARM_DAYS", "30")
)
EDCH_LOCAL_SIGNING_KEYS_DIR = os.getenv("EDCH_LOCAL_SIGNING_KEYS_DIR", "").strip()
EDCH_SOAP_PATH = os.getenv("EDCH_SOAP_PATH", "").strip()
EDCH_SOAP_NAMESPACE = os.getenv(
    "EDCH_SOAP_NAMESPACE", "http://www.eclaimlink.ae/"
).strip()
EDCH_SOAP_ACTION_UPLOAD = os.getenv(
    "EDCH_SOAP_ACTION_UPLOAD", "http://www.eclaimlink.ae/UploadTransaction"
).strip()
EDCH_SOAP_ACTION_GET_NEW = os.getenv(
    "EDCH_SOAP_ACTION_GET_NEW", "http://www.eclaimlink.ae/GetNewTransactions"
).strip()
EDCH_SOAP_ACTION_SET_DOWNLOADED = os.getenv(
    "EDCH_SOAP_ACTION_SET_DOWNLOADED",
    "http://www.eclaimlink.ae/SetTransactionDownloaded",
).strip()
EDCH_SOAP_ACTION_SEARCH = os.getenv(
    "EDCH_SOAP_ACTION_SEARCH", "http://www.eclaimlink.ae/SearchTransactions"
).strip()
EDCH_SOAP_ACTION_DOWNLOAD = os.getenv(
    "EDCH_SOAP_ACTION_DOWNLOAD", "http://www.eclaimlink.ae/DownloadTransaction"
).strip()
EDCH_INBOUND_MODE = os.getenv("EDCH_INBOUND_MODE", "both").strip().lower()
EDCH_WEBHOOK_HMAC_SECRET = os.getenv("EDCH_WEBHOOK_HMAC_SECRET", "")
EDCH_WEBHOOK_MAX_BYTES = int(os.getenv("EDCH_WEBHOOK_MAX_BYTES", str(6 * 1024 * 1024)))
EDCH_RA_POLL_LOOKBACK_DAYS = int(os.getenv("EDCH_RA_POLL_LOOKBACK_DAYS", "45"))
EDCH_OUTBOUND_QUEUE_MODE = os.getenv("EDCH_OUTBOUND_QUEUE_MODE", "celery").strip().lower()
EDCH_SQS_QUEUE_URLS_JSON = os.getenv("EDCH_SQS_QUEUE_URLS_JSON", "")
EDCH_SQS_SUBMISSION_URL = os.getenv("EDCH_SQS_SUBMISSION_URL", "").strip()
EDCH_SQS_STATUS_POLL_URL = os.getenv("EDCH_SQS_STATUS_POLL_URL", "").strip()
EDCH_SQS_REMITTANCE_URL = os.getenv("EDCH_SQS_REMITTANCE_URL", "").strip()
EDCH_SQS_APPEAL_GEN_URL = os.getenv("EDCH_SQS_APPEAL_GEN_URL", "").strip()
EDCH_RETRY_MAX_ATTEMPTS = int(os.getenv("EDCH_RETRY_MAX_ATTEMPTS", "5"))
EDCH_RETRY_BASE_DELAY_SECONDS = float(os.getenv("EDCH_RETRY_BASE_DELAY_SECONDS", "2"))
EDCH_RETRY_MAX_DELAY_SECONDS = float(os.getenv("EDCH_RETRY_MAX_DELAY_SECONDS", "300"))
EDCH_SWEEP_STUCK_HOURS = float(os.getenv("EDCH_SWEEP_STUCK_HOURS", "24"))
EDCH_DLQ_MODE = os.getenv("EDCH_DLQ_MODE", "log").strip().lower()
EDCH_SQS_DLQ_URL = os.getenv("EDCH_SQS_DLQ_URL", "").strip()
EDCH_DLQ_ALERT_ENABLED = os.getenv("EDCH_DLQ_ALERT_ENABLED", "true").lower() in (
    "1", "true", "yes"
)
