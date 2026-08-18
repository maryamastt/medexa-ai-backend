"""
config/settings_test.py

Test settings — the only safe way to run `manage.py test` in this project.

    python manage.py test apps.rules --settings=config.settings_test

Why this file has to exist at all
--------------------------------
config/settings.py resolves DATABASES from DATABASE_URL, which in a real
developer's .env points at the hosted Supabase instance. Django's test runner
does not politely ask before touching a database: it CREATEs test_<NAME>, and
on an existing test database it offers to DESTROY it. Pointing that machinery
at a shared hosted Postgres is a data-loss incident waiting for someone to be
in a hurry.

settings.py documents an escape hatch for restricted environments —
TEST_DATABASE_NAME plus --keepdb, so Django reuses a database instead of
creating one. That hatch is exactly the hazard: set TEST_DATABASE_NAME to a
name the hosted role can already write to and the suite runs, with full write
access, against real rows. TestCase wraps each test in a transaction and rolls
back, so it usually looks fine — right up to the first TransactionTestCase,
which truncates tables instead, or the first test that legitimately commits.
"Usually rolls back" is not a safety property.

The design rule here is fail closed
-----------------------------------
This module deliberately does NOT read DATABASE_URL. Not as a fallback, not
even as a last resort. Inheriting the production DSN by default is the entire
bug class being closed, and a fallback would reintroduce it the moment
TEST_DATABASE_URL was forgotten — which is precisely when the protection is
needed. An unset TEST_DATABASE_URL means "use the documented local default",
never "use whatever the app uses".

_assert_local() then rejects any non-loopback host outright. That is
belt-and-braces on top of not reading DATABASE_URL, and it is worth having:
the check is what stops someone from "temporarily" exporting
TEST_DATABASE_URL=<supabase dsn> to debug a failure and forgetting. The guard
runs at import, before Django opens a single connection, so a misconfigured
run dies with an explanatory error instead of a mangled database.

There is no environment variable to override the guard. An override flag would
become the thing people set when they are in a hurry, which is the same
population of humans the guard exists to protect.
"""
from __future__ import annotations

import os
import urllib.parse

from config.settings import *  # noqa: F401,F403

# Loopback only. Postgres over a unix socket has no hostname, hence the empty
# string: that cannot reach a hosted instance either.
_LOCAL_HOSTS = frozenset({"localhost", "127.0.0.1", "::1", ""})

# Deliberately NOT os.getenv("DATABASE_URL") as a fallback — see the module
# docstring. The default is a local development Postgres and nothing else.
_TEST_DATABASE_URL = os.getenv(
    "TEST_DATABASE_URL", "postgres://medexa:medexa@localhost:5432/medexa"
)


def _assert_local(dsn: str) -> urllib.parse.ParseResult:
    """
    Refuse to run the test suite against anything that is not local Postgres.

    Raised at import time on purpose. By the time the runner would otherwise
    call CREATE DATABASE or offer to destroy an existing one, it is too late for
    an error message to help.
    """
    parsed = urllib.parse.urlparse(dsn)

    if not parsed.scheme.startswith("postgres"):
        raise RuntimeError(
            f"TEST_DATABASE_URL must be a postgres:// DSN, got {parsed.scheme!r}://"
        )

    host = (parsed.hostname or "").lower()
    if host not in _LOCAL_HOSTS:
        raise RuntimeError(
            f"Refusing to run tests against non-local database host {host!r}.\n"
            "The test runner CREATEs and DESTROYs databases, so it must never be "
            "pointed at a hosted or shared instance.\n"
            "Set TEST_DATABASE_URL to a local Postgres, e.g.\n"
            "  postgres://medexa:medexa@localhost:5432/medexa"
        )
    return parsed


_parsed = _assert_local(_TEST_DATABASE_URL)

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": _parsed.path.lstrip("/").split("?")[0] or "postgres",
        "USER": urllib.parse.unquote(_parsed.username or ""),
        "PASSWORD": urllib.parse.unquote(_parsed.password or ""),
        "HOST": _parsed.hostname or "localhost",
        "PORT": _parsed.port or 5432,
        # Local Postgres generally has no TLS configured; "prefer" uses it when
        # offered and does not fail when it is not.
        "OPTIONS": {"sslmode": "prefer"},
        # A fixed, obvious test database name. Left to Django this would be
        # test_<NAME>, which for a local DB named "medexa" is fine but reads as
        # ambiguous in psql next to the real one.
        "TEST": {"NAME": os.getenv("TEST_DATABASE_NAME", "test_medexa_rules")},
    }
}

# Hashing dominates runtime in any suite that creates users, and these tests
# create several. The insecure hasher is a correct trade here and nowhere else:
# no password in a throwaway test database protects anything.
PASSWORD_HASHERS = ["django.contrib.auth.hashers.MD5PasswordHasher"]

# Tests assert on raised exceptions and returned status codes, so Django's
# request/exception logging is pure noise that buries real failures.
LOGGING_CONFIG = None

# Locmem instead of whatever the app configures: a test must never enqueue work
# to a shared broker, and must never depend on one being reachable.
EMAIL_BACKEND = "django.core.mail.backends.locmem.EmailBackend"
CELERY_TASK_ALWAYS_EAGER = True

DEBUG = False
