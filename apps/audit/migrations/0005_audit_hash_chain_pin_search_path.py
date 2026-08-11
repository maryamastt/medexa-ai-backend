"""
Pin trg_audit_event_chain()'s search_path so the hash chain never depends on
the calling session's search_path.

Discovered via the reconciliation agent test suite: Supabase installs
pgcrypto into an `extensions` schema, not `public`. The un-pinned function
resolved `digest()` fine under sessions whose search_path happened to include
`extensions` (e.g. a fresh direct psql/psycopg connection), but the app's
actual Django connections showed only `"$user", public` — plausibly a
pooled/older backend session whose search_path predates whatever added
`extensions` to the role's default. Since every `log_event()` call (i.e.
nearly every state-changing action in the app) inserts into audit_event and
fires this trigger, that mismatch silently broke every audited write path in
that condition — not just reconciliation. Pinning the function's own
search_path via `SET search_path` makes it resolve `digest()` deterministically
regardless of the calling session, which is also standard hardening against
search_path-hijacking on SECURITY-relevant functions.
"""
from django.db import migrations


PIN_SEARCH_PATH_SQL = """
ALTER FUNCTION trg_audit_event_chain() SET search_path = public, extensions, pg_temp;
"""

UNPIN_SEARCH_PATH_SQL = """
ALTER FUNCTION trg_audit_event_chain() RESET search_path;
"""


class Migration(migrations.Migration):

    dependencies = [
        ("audit", "0004_audit_hash_chain_trigger"),
    ]

    operations = [
        migrations.RunSQL(PIN_SEARCH_PATH_SQL, reverse_sql=UNPIN_SEARCH_PATH_SQL),
    ]
