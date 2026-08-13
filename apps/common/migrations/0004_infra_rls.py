"""
RLS for the two API-infrastructure tables added in 0003 (§3.8.3).

Both carry a nullable tenant_id — an Idempotency-Key or async operation can be
claimed before a tenant is resolved — so they take the NULLABLE_TENANT_TABLES
policy shape from 0002_rls rather than the strict one.
"""
from django.db import migrations

TABLES = ["idempotency_record", "async_operation"]


def _enable(table: str) -> str:
    condition = "(tenant_id = current_setting('app.tenant_id', true)::uuid OR tenant_id IS NULL)"
    return (
        f'ALTER TABLE "{table}" ENABLE ROW LEVEL SECURITY;\n'
        f'ALTER TABLE "{table}" FORCE ROW LEVEL SECURITY;\n'
        f'CREATE POLICY tenant_isolation ON "{table}" '
        f"USING {condition} WITH CHECK {condition};\n"
    )


def _disable(table: str) -> str:
    return (
        f'DROP POLICY IF EXISTS tenant_isolation ON "{table}";\n'
        f'ALTER TABLE "{table}" NO FORCE ROW LEVEL SECURITY;\n'
        f'ALTER TABLE "{table}" DISABLE ROW LEVEL SECURITY;\n'
    )


class Migration(migrations.Migration):

    dependencies = [
        ("common", "0003_initial"),
    ]

    operations = [
        migrations.RunSQL(
            "\n".join(_enable(t) for t in TABLES),
            reverse_sql="\n".join(_disable(t) for t in TABLES),
        ),
    ]
