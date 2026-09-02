-- Pre-auth tenant RLS (IMPROVEMENTS #11).
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'authorization_request',
    'document_requirement',
    'rule_layer_result',
    'outbox_event',
    'preauth_review',
    'preauth_operation',
    'authorization_request_history'
  ] LOOP
    IF to_regclass('public.' || tbl) IS NULL THEN CONTINUE; END IF;
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public' AND tablename = tbl AND policyname = 'tenant_isolation'
    ) THEN
      EXECUTE format(
        'CREATE POLICY tenant_isolation ON %I FOR ALL USING (tenant_id = current_setting(''app.tenant_id'', true)::uuid) WITH CHECK (tenant_id = current_setting(''app.tenant_id'', true)::uuid)',
        tbl
      );
    END IF;
  END LOOP;
END $$;

CREATE TABLE IF NOT EXISTS preauth_rls_self_test (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL,
  label text NOT NULL DEFAULT ''
);
ALTER TABLE preauth_rls_self_test ENABLE ROW LEVEL SECURITY;
ALTER TABLE preauth_rls_self_test FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'preauth_rls_self_test' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY tenant_isolation ON preauth_rls_self_test
      FOR ALL
      USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
      WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid);
  END IF;
END $$;
