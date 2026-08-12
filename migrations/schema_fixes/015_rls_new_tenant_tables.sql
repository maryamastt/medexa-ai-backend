-- Phase 0 corrective migration
-- LLD §3.8 — RLS for newly added tenant-scoped tables
-- Mirrors apps/common/migrations/0002_rls.py pattern.

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['referral', 'activity_observation']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (tenant_id = current_setting(''app.tenant_id'', true)::uuid) WITH CHECK (tenant_id = current_setting(''app.tenant_id'', true)::uuid)',
      t
    );
  END LOOP;
END $$;

-- Ensure medexa_app can DML new tables if role exists.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'medexa_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON referral TO medexa_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON activity_observation TO medexa_app;
    GRANT SELECT ON ref_benefit_package TO medexa_app;
    GRANT SELECT ON ref_observation_code TO medexa_app;
  END IF;
END $$;
