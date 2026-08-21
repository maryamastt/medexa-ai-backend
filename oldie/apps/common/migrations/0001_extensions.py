from django.db import migrations


EXTENSIONS = [
    # Supabase preinstalls extensions into a dedicated `extensions` schema and
    # puts it on the role search_path; a plain Postgres database has neither.
    # audit.0005/0006 reference the schema by name, so create it everywhere
    # rather than making each of those migrations conditional.
    "CREATE SCHEMA IF NOT EXISTS extensions;",
    "CREATE EXTENSION IF NOT EXISTS pgcrypto;",
    "CREATE EXTENSION IF NOT EXISTS citext;",
    # pgvector may not be installed on every host — best-effort.
    "DO $$ BEGIN CREATE EXTENSION IF NOT EXISTS vector; EXCEPTION WHEN OTHERS THEN NULL; END $$;",
]


class Migration(migrations.Migration):
    initial = True

    dependencies = []

    # Nothing *depends* on this migration, so without run_before Django's graph
    # is free to schedule it after the migrations that use the types it
    # installs — accounts' citext email column, rag's vector column. That
    # happens to work against a database where the extensions already exist
    # (Supabase preinstalls them) and fails on a fresh one, which is why the
    # test database could not be built.
    run_before = [
        ("accounts", "0001_initial"),
        ("rag", "0001_initial"),
    ]

    operations = [
        migrations.RunSQL(sql, reverse_sql=migrations.RunSQL.noop)
        for sql in EXTENSIONS
    ]
