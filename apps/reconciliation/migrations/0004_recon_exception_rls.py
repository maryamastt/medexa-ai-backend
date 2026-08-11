"""
RLS for `recon_exception` (§3.8.3) — added after common.0002_rls already ran,
so it can't just extend that migration's table list; same tenant_isolation
policy shape against the existing `medexa_app` role.
"""
from django.db import migrations

TABLE = "recon_exception"

FORWARD_SQL = (
    f'ALTER TABLE "{TABLE}" ENABLE ROW LEVEL SECURITY;\n'
    f'ALTER TABLE "{TABLE}" FORCE ROW LEVEL SECURITY;\n'
    f'CREATE POLICY tenant_isolation ON "{TABLE}" '
    f"USING (tenant_id = current_setting('app.tenant_id', true)::uuid) "
    f"WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);\n"
)

REVERSE_SQL = (
    f'DROP POLICY IF EXISTS tenant_isolation ON "{TABLE}";\n'
    f'ALTER TABLE "{TABLE}" NO FORCE ROW LEVEL SECURITY;\n'
    f'ALTER TABLE "{TABLE}" DISABLE ROW LEVEL SECURITY;\n'
)


class Migration(migrations.Migration):

    dependencies = [
        ("common", "0002_rls"),
        ("reconciliation", "0003_reconexception_reconciliation_agent_decision_and_more"),
    ]

    operations = [
        migrations.RunSQL(FORWARD_SQL, reverse_sql=REVERSE_SQL),
    ]
