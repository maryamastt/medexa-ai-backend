"""
Tenant context for Postgres RLS (§3.8.3): every tenant-scoped table's policy
checks `current_setting('app.tenant_id', true)`, so requests must set this
per-connection GUC before touching the DB.

NULL_TENANT is deliberately not a real tenant id — RLS's `tenant_id = X`
comparison is never true against it, so unauthenticated/unresolved requests
see zero rows (fail closed) instead of leaking whatever tenant used this
pooled connection last.
"""
from __future__ import annotations

from django.db import connection

NULL_TENANT = "00000000-0000-0000-0000-000000000000"


def set_tenant_context(tenant_id) -> None:
    with connection.cursor() as cur:
        cur.execute("SELECT set_config('app.tenant_id', %s, false)", [str(tenant_id or NULL_TENANT)])


def reset_tenant_context() -> None:
    set_tenant_context(NULL_TENANT)
