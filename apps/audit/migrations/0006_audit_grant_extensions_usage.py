"""
Grant `medexa_app` USAGE on the `extensions` schema.

0005 pinned trg_audit_event_chain()'s search_path to include `extensions`
(where Supabase installs pgcrypto), but the trigger is SECURITY INVOKER — it
runs as whichever role fires it, i.e. `medexa_app` in production, not the
function owner. Postgres silently skips schemas the calling role lacks USAGE
on when resolving unqualified names via search_path (reporting "function
does not exist" rather than a permission error), so 0005 alone was not
sufficient: `medexa_app` had EXECUTE on pgcrypto's functions (granted to
PUBLIC by default) but not USAGE on the schema itself, so digest() still
couldn't be found. This is the missing half of the fix.
"""
from django.db import migrations


GRANT_SQL = "GRANT USAGE ON SCHEMA extensions TO medexa_app;"
REVOKE_SQL = "REVOKE USAGE ON SCHEMA extensions FROM medexa_app;"


class Migration(migrations.Migration):

    dependencies = [
        ("audit", "0005_audit_hash_chain_pin_search_path"),
    ]

    operations = [
        migrations.RunSQL(GRANT_SQL, reverse_sql=REVOKE_SQL),
    ]
