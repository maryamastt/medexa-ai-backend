-- WP-39/40: AuditEvent hash chain columns + append-only triggers; Provenance table (LLD).

ALTER TABLE "audit_event" ADD COLUMN IF NOT EXISTS "sequence" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "audit_event" ADD COLUMN IF NOT EXISTS "content_hash" TEXT;
ALTER TABLE "audit_event" ADD COLUMN IF NOT EXISTS "prev_hash" TEXT;

CREATE INDEX IF NOT EXISTS "audit_event_tenant_id_sequence_idx" ON "audit_event"("tenant_id", "sequence");

CREATE OR REPLACE FUNCTION medexa_audit_event_immutable()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_event is append-only: UPDATE/DELETE forbidden';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_event_no_update ON "audit_event";
CREATE TRIGGER trg_audit_event_no_update
  BEFORE UPDATE ON "audit_event"
  FOR EACH ROW EXECUTE PROCEDURE medexa_audit_event_immutable();

DROP TRIGGER IF EXISTS trg_audit_event_no_delete ON "audit_event";
CREATE TRIGGER trg_audit_event_no_delete
  BEFORE DELETE ON "audit_event"
  FOR EACH ROW EXECUTE PROCEDURE medexa_audit_event_immutable();

CREATE TABLE IF NOT EXISTS "provenance" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "resource_type" TEXT NOT NULL,
    "resource_id" UUID NOT NULL,
    "source" TEXT NOT NULL,
    "agent" TEXT,
    "model_invocation_id" TEXT,
    "rule_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "provenance_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "provenance_tenant_id_resource_type_resource_id_idx"
  ON "provenance"("tenant_id", "resource_type", "resource_id");

DO $$ BEGIN
  ALTER TABLE "provenance" ADD CONSTRAINT "provenance_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
