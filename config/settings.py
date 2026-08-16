from pathlib import Path
import os
import sys

from dotenv import load_dotenv

load_dotenv()

BASE_DIR = Path(__file__).resolve().parent.parent

SECRET_KEY = os.getenv("DJANGO_SECRET_KEY", "dev-insecure-change-me")
DEBUG = os.getenv("DJANGO_DEBUG", "True").lower() in ("1", "true", "yes")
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
    "apps.canonical.apps.CanonicalConfig",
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
    "migrate",
    "makemigrations",
    "sqlmigrate",
    "showmigrations",
    "dbshell",
    "seed_dictionaries",
    "seed_baseline_rules",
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
_db_config["OPTIONS"] = {"sslmode": _sslmode}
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
        "http://localhost:3000,http://127.0.0.1:3000,https://ijaza-fe.vercel.app,https://medexa-fe-ast-team.vercel.app",
    ).split(",")
    if o.strip()
]
CORS_ALLOW_CREDENTIALS = True
# Preview deployments (*.vercel.app) when exact origin is not listed above.
CORS_ALLOWED_ORIGIN_REGEXES = [
    r.strip()
    for r in os.getenv(
        "CORS_ALLOWED_ORIGIN_REGEXES",
        r"^https://.*\.vercel\.app$",
    ).split(",")
    if r.strip()
]
# Pre-Auth FE (API §5.6) — custom headers beyond corsheaders defaults.
CORS_ALLOW_HEADERS = list(
    {
        "accept",
        "accept-encoding",
        "authorization",
        "content-type",
        "dnt",
        "origin",
        "user-agent",
        "x-csrftoken",
        "x-requested-with",
        "x-tenant-id",
        "x-correlation-id",
        "x-actor",
        "idempotency-key",
    }
)

# Cognito (ijaza-fe login)
COGNITO_REGION = os.getenv("COGNITO_REGION", "me-central-1")
COGNITO_USER_POOL_ID = os.getenv("COGNITO_USER_POOL_ID", "")
COGNITO_APP_CLIENT_ID = os.getenv("COGNITO_APP_CLIENT_ID", "")
JWT_SIGNING_SECRET = os.getenv("JWT_SIGNING_SECRET", "")

# Require JWT when Cognito or JWT_SIGNING_SECRET is configured
_AUTH_CONFIGURED = bool(COGNITO_USER_POOL_ID and COGNITO_APP_CLIENT_ID) or bool(
    JWT_SIGNING_SECRET
)
AUTH_REQUIRED = os.getenv(
    "AUTH_REQUIRED",
    "True" if _AUTH_CONFIGURED else "False",
).lower() in ("1", "true", "yes")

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

# --- Reconciliation (API Specification §5.8, LLD §6.5) ----------------------
# "Materiality tolerances are configuration, not hard-coded — a facility
# defines what counts as a material variance." Per-tenant overrides live in
# tenant.settings; these are the platform defaults.
RECON_MATERIALITY_TOLERANCE_AED = os.getenv("RECON_MATERIALITY_TOLERANCE_AED", "0.00")

# --- Appeals (API Specification §5.9 AppealScore) ---------------------------
# Days from settlement in which an appeal may still be filed, and the value
# band the 30%-weighted `value` component is scaled against.
APPEAL_WINDOW_DAYS = int(os.getenv("APPEAL_WINDOW_DAYS", "30"))
APPEAL_VALUE_CEILING_AED = os.getenv("APPEAL_VALUE_CEILING_AED", "10000.00")
APPEAL_DEFAULT_WINNABILITY = os.getenv("APPEAL_DEFAULT_WINNABILITY", "50.00")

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

# Run tasks inline unless a broker is explicitly configured. Without this a
# local `runserver` with no Redis would block on .delay() and the async
# endpoints would appear to hang; with CELERY_BROKER_URL set, dispatch is real.
CELERY_TASK_ALWAYS_EAGER = (
    os.getenv("CELERY_TASK_ALWAYS_EAGER", "").lower() in ("1", "true", "yes")
    or not os.getenv("CELERY_BROKER_URL")
    # The test database is rolled back per test, so a task dispatched to a real
    # worker would look for rows that only exist inside the test transaction.
    or "test" in sys.argv
)
CELERY_TASK_EAGER_PROPAGATES = False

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
GROQ_MODEL = os.getenv("GROQ_MODEL", "llama-3.3-70b-versatile")
EMBEDDING_MODEL = os.getenv("EMBEDDING_MODEL", "sentence-transformers/all-MiniLM-L6-v2")
