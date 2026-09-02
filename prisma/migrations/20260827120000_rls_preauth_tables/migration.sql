-- Idempotent pre-auth RLS for tables not covered by enable_rls at authoring time.

-- Idempotent tenant RLS (safe when enable_rls already applied policies).
DO $$ BEGIN
  ALTER TABLE "outbox_event" ENABLE ROW LEVEL SECURITY;
  ALTER TABLE "outbox_event" FORCE ROW LEVEL SECURITY;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'outbox_event' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY "tenant_isolation" ON "outbox_event"
      FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);
  END IF;
END $$;

-- Idempotent tenant RLS (safe when enable_rls already applied policies).
DO $$ BEGIN
  ALTER TABLE "preauth_review" ENABLE ROW LEVEL SECURITY;
  ALTER TABLE "preauth_review" FORCE ROW LEVEL SECURITY;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'preauth_review' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY "tenant_isolation" ON "preauth_review"
      FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid);
  END IF;
END $$;

