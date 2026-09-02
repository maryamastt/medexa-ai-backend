-- WP-31: durable clinical-to-revenue pipeline handoff (idempotent per Case).
--
-- Parent tables (case, tenant, consultation_note) are RLS-protected and their
-- policies read current_setting('app.tenant_id'). FK validation scans those
-- tables, so register a harmless session GUC before adding constraints.

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);

CREATE TABLE "rcm_pipeline_handoff" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "consultation_note_id" UUID NOT NULL,
    "idempotency_key" VARCHAR(160) NOT NULL,
    "status" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    "event_id" UUID NOT NULL,
    "execution_arn" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dispatched_at" TIMESTAMP(3),
    "last_error_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rcm_pipeline_handoff_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "rcm_pipeline_handoff_idempotency_key_key" ON "rcm_pipeline_handoff"("idempotency_key");
CREATE UNIQUE INDEX "uniq_rcm_handoff_tenant_case" ON "rcm_pipeline_handoff"("tenant_id", "case_id");
CREATE INDEX "rcm_pipeline_handoff_tenant_id_status_created_at_idx" ON "rcm_pipeline_handoff"("tenant_id", "status", "created_at");

ALTER TABLE "rcm_pipeline_handoff" ADD CONSTRAINT "rcm_pipeline_handoff_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "rcm_pipeline_handoff" ADD CONSTRAINT "rcm_pipeline_handoff_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "rcm_pipeline_handoff" ADD CONSTRAINT "rcm_pipeline_handoff_consultation_note_id_fkey" FOREIGN KEY ("consultation_note_id") REFERENCES "consultation_note"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

DO $$
BEGIN
  ALTER TABLE "rcm_pipeline_handoff" ENABLE ROW LEVEL SECURITY;
  ALTER TABLE "rcm_pipeline_handoff" FORCE ROW LEVEL SECURITY;
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'rcm_pipeline_handoff' AND policyname = 'tenant_isolation'
  ) THEN
    CREATE POLICY "tenant_isolation" ON "rcm_pipeline_handoff"
      FOR ALL
      USING (tenant_id = current_setting('app.tenant_id')::uuid);
  END IF;
END $$;
