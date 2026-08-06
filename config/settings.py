from pathlib import Path
import os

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
    # Domain apps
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
    # Ambient Listening (kept from master; Encounter/AuditEvent live in Medexa apps)
    "apps.ambient_listening.audio",
    "apps.ambient_listening.transcripts",
    "apps.ambient_listening.clinical_facts",
    "apps.ambient_listening.coding",
    "apps.ambient_listening.soap_notes",
    # Standalone deterministic Eligibility Agent mock API. Its AppConfig uses a
    # distinct label so it can coexist with the main apps.eligibility domain app.
    "eligibility.apps.EligibilityConfig",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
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

_DATABASE_URL = os.getenv("DATABASE_URL", f"sqlite:///{BASE_DIR / 'db.sqlite3'}")

if _DATABASE_URL.startswith("postgres"):
    import urllib.parse as _url

    _u = _url.urlparse(_DATABASE_URL)
    _qs = dict(_url.parse_qsl(_u.query))
    _db_name = _u.path.lstrip("/").split("?")[0] or "postgres"
    _db_config = {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": _db_name,
        "USER": _url.unquote(_u.username or ""),
        "PASSWORD": _url.unquote(_u.password or ""),
        "HOST": _u.hostname,
        "PORT": _u.port or 5432,
    }
    # Supabase (and most hosted Postgres) require TLS.
    _sslmode = _qs.get("sslmode", "require")
    _db_config["OPTIONS"] = {"sslmode": _sslmode}
    DATABASES = {"default": _db_config}
else:
    DATABASES = {
        "default": {
            "ENGINE": "django.db.backends.sqlite3",
            "NAME": BASE_DIR / "db.sqlite3",
        }
    }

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
AUTH_USER_MODEL = "accounts.User"

CORS_ALLOWED_ORIGINS = [
    o.strip()
    for o in os.getenv(
        "CORS_ALLOWED_ORIGINS",
        "http://localhost:3000,http://127.0.0.1:3000,https://ijaza-fe.vercel.app",
    ).split(",")
    if o.strip()
]
CORS_ALLOW_CREDENTIALS = True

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
GROQ_MODEL = os.getenv("GROQ_MODEL", "llama-3.3-70b-versatile")
EMBEDDING_MODEL = os.getenv("EMBEDDING_MODEL", "sentence-transformers/all-MiniLM-L6-v2")
EMBEDDING_DIMENSIONS = int(os.getenv("EMBEDDING_DIMENSIONS", "384"))
