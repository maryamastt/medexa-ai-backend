"""
Extend §3.8.3 RLS to rule_layer_result (added by preauth/0003 to replace the
single authorization_request.cited_rule FK). It's a TenantScopedModel exactly
like authorization_request, so it must carry the same tenant-isolation policy
— 0002_rls predates this table and can't be edited in place (already-applied
migrations are immutable), hence this additive follow-up.
"""
from django.db import migrations

TABLE = "rule_layer_result"

FORWARD_SQL = (
    f'ALTER TABLE "{TABLE}" ENABLE ROW LEVEL SECURITY;\n'
    f'ALTER TABLE "{TABLE}" FORCE ROW LEVEL SECURITY;\n'
    f'CREATE POLICY tenant_isolation ON "{TABLE}" '
    "USING (tenant_id = current_setting('app.tenant_id', true)::uuid) "
    "WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);\n"
)

REVERSE_SQL = (
    f'DROP POLICY IF EXISTS tenant_isolation ON "{TABLE}";\n'
    f'ALTER TABLE "{TABLE}" NO FORCE ROW LEVEL SECURITY;\n'
    f'ALTER TABLE "{TABLE}" DISABLE ROW LEVEL SECURITY;\n'
)


class Migration(migrations.Migration):

    dependencies = [
        ("common", "0002_rls"),
        ("preauth", "0003_rulelayerresult_remove_authorizationrequest_case_and_more"),
    ]

    operations = [
        migrations.RunSQL(FORWARD_SQL, reverse_sql=REVERSE_SQL),
    ]
