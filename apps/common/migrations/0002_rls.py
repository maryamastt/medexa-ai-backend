"""
Postgres RLS (§3.8.3): every tenant-scoped table gets `tenant_id = current
tenant OR (nullable tenant_id IS NULL for global rows)`, enforced against a
new non-superuser `medexa_app` role — the tenant-facing API's role, distinct
from the bypass-RLS role used for migrations/ops (§3.8.3's own distinction).

`medexa_app` is created here with NOLOGIN; the app does not connect as this
role yet (DATABASE_URL is unchanged) — cutting the live connection over to it
is a deliberate, separate, manual step (see apps/common/RLS_CUTOVER.md) once
its password is set and the connection string is updated, so a bad grant here
can't lock out the running deployment.
"""
from django.db import migrations


# Tables with tenant_id NOT NULL: policy = exact tenant match.
STRICT_TENANT_TABLES = [
    "admission_info", "agent_decision", "app_user", "appeal", "audit_event",
    "authorization_request", "case", "case_status_history", "claim_submission",
    "complaint_case", "concurrent_review", "consultation_note", "coverage",
    "dashboard_snapshot", "denial_case", "diagnosis", "discharge_summary",
    "divergence", "divergence_resolution", "document", "document_access_log",
    "document_requirement", "documentation_query", "eclaim_payload",
    "eligibility_benefit", "eligibility_check", "eligibility_check_item",
    "encounter", "graduation_cell", "hical_report", "impact_metric",
    "learning_event", "model_invocation_log", "note_section", "notification",
    "patient", "payer_insight", "payer_playbook", "payer_stats", "provenance",
    "reconciliation", "recovery_case", "remit_line", "remittance",
    "resubmission", "scrub_finding", "service_line", "service_order",
    "session", "shadow_comparison", "stay", "stay_coverage", "supporting_doc",
    "token_vault", "user_role", "variance", "visit",
]

# Tables where tenant_id is nullable (global/reference rows alongside
# tenant-owned ones): policy also admits tenant_id IS NULL rows.
NULLABLE_TENANT_TABLES = ["admission_rule", "login_audit", "rag_embedding", "rule"]

# audit_event is append-only by trigger (0004_audit_hash_chain_trigger); drop
# UPDATE/DELETE grants too so the LLD's "no UPDATE/DELETE grants" (§3.3.14)
# holds even for a role that doesn't have BYPASSRLS.
NO_MUTATE_TABLES = ["audit_event"]


def _enable_rls_sql(table: str, nullable: bool) -> str:
    condition = "tenant_id = current_setting('app.tenant_id', true)::uuid"
    if nullable:
        condition = f"({condition} OR tenant_id IS NULL)"
    return (
        f'ALTER TABLE "{table}" ENABLE ROW LEVEL SECURITY;\n'
        f'ALTER TABLE "{table}" FORCE ROW LEVEL SECURITY;\n'
        f'CREATE POLICY tenant_isolation ON "{table}" '
        f"USING ({condition}) WITH CHECK ({condition});\n"
    )


def _disable_rls_sql(table: str) -> str:
    return (
        f'DROP POLICY IF EXISTS tenant_isolation ON "{table}";\n'
        f'ALTER TABLE "{table}" NO FORCE ROW LEVEL SECURITY;\n'
        f'ALTER TABLE "{table}" DISABLE ROW LEVEL SECURITY;\n'
    )


FORWARD_SQL = "\n".join(
    [_enable_rls_sql(t, nullable=False) for t in STRICT_TENANT_TABLES]
    + [_enable_rls_sql(t, nullable=True) for t in NULLABLE_TENANT_TABLES]
)

REVERSE_SQL = "\n".join(
    _disable_rls_sql(t) for t in STRICT_TENANT_TABLES + NULLABLE_TENANT_TABLES
)

ROLE_SQL = """
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'medexa_app') THEN
        CREATE ROLE medexa_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
    END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO medexa_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO medexa_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO medexa_app;
REVOKE UPDATE, DELETE ON audit_event FROM medexa_app;

-- Future migrations' CREATE TABLE keep working under medexa_app without a
-- manual grant step each time.
ALTER DEFAULT PRIVILEGES IN SCHEMA public
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO medexa_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
    GRANT USAGE, SELECT ON SEQUENCES TO medexa_app;
"""

ROLE_REVERSE_SQL = """
ALTER DEFAULT PRIVILEGES IN SCHEMA public
    REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM medexa_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
    REVOKE USAGE, SELECT ON SEQUENCES FROM medexa_app;
REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM medexa_app;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM medexa_app;
REVOKE USAGE ON SCHEMA public FROM medexa_app;
"""


class Migration(migrations.Migration):

    dependencies = [
        ("common", "0001_extensions"),
        ("accounts", "0002_remove_appuser_last_login_remove_appuser_password_and_more"),
        ("analytics", "0001_initial"),
        ("agents", "0003_remove_agentdecision_agent_decis_model_i_0ef443_idx_and_more"),
        ("audit", "0004_audit_hash_chain_trigger"),
        ("claim_submission", "0003_remove_scrubfinding_scrub_findi_brvr_ru_20f8a2_idx_and_more"),
        ("claims", "0003_denialcode_dictcpt_dictddc_dicticd10cm_dictirdrg_and_more"),
        ("denials", "0002_alter_denialcase_denial_code"),
        ("documents", "0002_alter_documentaccesslog_user_email"),
        ("eligibility", "0002_eligibilitycheck_department_eligibilitycheck_outcome_and_more"),
        ("encounters", "0002_remove_serviceorder_auth_request_id_and_more"),
        ("preauth", "0002_alter_authorizationrequest_cited_rule_and_more"),
        ("rag", "0002_alter_ragembedding_embedding_and_more"),
        ("reconciliation", "0002_remove_variance_appeal_id_variance_appeal_and_more"),
        ("rules", "0002_seed_resolution_categories"),
    ]

    operations = [
        migrations.RunSQL(ROLE_SQL, reverse_sql=ROLE_REVERSE_SQL),
        migrations.RunSQL(FORWARD_SQL, reverse_sql=REVERSE_SQL),
    ]
