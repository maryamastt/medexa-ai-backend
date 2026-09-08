-- WP Saif ambient re-integration (WP-170/171/172/174/175/31)
-- Additive after 20260902120000_preauth_operation_and_history.
-- Idempotent for: (A) fresh DBs and (B) DBs that already applied deleted Saif migrations.

ALTER TABLE dict_cpt
  ADD COLUMN IF NOT EXISTS is_time_based BOOLEAN NOT NULL DEFAULT false;

INSERT INTO dict_cpt (code, description, active, is_time_based, time_minimum_minutes, time_unit_minutes)
VALUES
  ('97110', 'Therapeutic exercises', true, true, 13, 15),
  ('97112', 'Neuromuscular reeducation', true, true, 13, 15),
  ('97116', 'Gait training therapy', true, true, 13, 15),
  ('97140', 'Manual therapy techniques', true, true, 13, 15),
  ('97530', 'Therapeutic activities', true, true, 13, 15),
  ('97032', 'Electrical stimulation', true, true, 13, 15),
  ('97035', 'Ultrasound therapy', true, true, 13, 15),
  ('90901', 'Biofeedback training', true, true, 13, 15),
  ('95851', 'Range of motion measurements', true, true, 13, 15)
ON CONFLICT (code) DO UPDATE SET
  active = EXCLUDED.active,
  is_time_based = EXCLUDED.is_time_based,
  time_minimum_minutes = EXCLUDED.time_minimum_minutes,
  time_unit_minutes = EXCLUDED.time_unit_minutes;

UPDATE dict_cpt
SET
  is_time_based = true,
  time_minimum_minutes = 13,
  time_unit_minutes = 15
WHERE code IN ('97110', '97112', '97116', '97140', '97530', '97032', '97035', '90901', '95851');

ALTER TABLE service_order DROP CONSTRAINT IF EXISTS chk_service_order_ended_after_started;
ALTER TABLE service_order DROP CONSTRAINT IF EXISTS chk_service_order_time_based_performed_requires_span;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'service_order'
      AND column_name = 'measured_minutes'
      AND is_generated = 'NEVER'
  ) THEN
    ALTER TABLE service_order DROP COLUMN measured_minutes;
  END IF;
END $$;

ALTER TABLE service_order
  ADD COLUMN IF NOT EXISTS measured_minutes integer GENERATED ALWAYS AS (
    CASE
      WHEN started_at IS NULL OR ended_at IS NULL THEN NULL
      ELSE floor(EXTRACT(EPOCH FROM (ended_at - started_at)) / 60)::integer
    END
  ) STORED;

ALTER TABLE service_order DROP CONSTRAINT IF EXISTS chk_service_order_ended_after_started;
ALTER TABLE service_order ADD CONSTRAINT chk_service_order_ended_after_started
  CHECK (ended_at IS NULL OR started_at IS NULL OR ended_at >= started_at);

ALTER TABLE service_order DROP CONSTRAINT IF EXISTS chk_service_order_time_based_performed_requires_span;
ALTER TABLE service_order ADD CONSTRAINT chk_service_order_time_based_performed_requires_span
  CHECK (
    NOT (is_time_based = true AND performed_at IS NOT NULL)
    OR (
      started_at IS NOT NULL
      AND ended_at IS NOT NULL
      AND ended_at >= started_at
      AND measured_minutes IS NOT NULL
    )
  );

ALTER TABLE service_order DROP CONSTRAINT IF EXISTS chk_service_order_release_requires_auth;
ALTER TABLE service_order ADD CONSTRAINT chk_service_order_release_requires_auth
  CHECK (
    release_state <> 'Released'
    OR auth_requirement <> 'Required'
    OR (authorization_number IS NOT NULL AND btrim(authorization_number) <> '')
  );

ALTER TABLE service_order DROP CONSTRAINT IF EXISTS chk_service_order_patient_notification_consistency;
ALTER TABLE service_order ADD CONSTRAINT chk_service_order_patient_notification_consistency
  CHECK (
    (patient_notified_at IS NULL AND patient_decision IS NULL)
    OR (patient_notified_at IS NOT NULL AND patient_decision IS NOT NULL)
  );

ALTER TABLE service_order DROP CONSTRAINT IF EXISTS chk_service_order_performed_after_notification;
ALTER TABLE service_order ADD CONSTRAINT chk_service_order_performed_after_notification
  CHECK (
    performed_at IS NULL
    OR patient_notified_at IS NULL
    OR performed_at >= patient_notified_at
  );

CREATE UNIQUE INDEX IF NOT EXISTS "uniq_case_consultation_note_id"
  ON "case"("consultation_note_id");

ALTER TABLE "app_user" ADD COLUMN IF NOT EXISTS "dha_licence_id" VARCHAR(32);

CREATE OR REPLACE FUNCTION medexa_consultation_note_signed_immutable()
RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'SIGNED' OR OLD.signed_at IS NOT NULL THEN
    RAISE EXCEPTION 'consultation_note is immutable after signature';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_consultation_note_signed_immutable ON "consultation_note";
CREATE TRIGGER trg_consultation_note_signed_immutable
  BEFORE UPDATE ON "consultation_note"
  FOR EACH ROW EXECUTE PROCEDURE medexa_consultation_note_signed_immutable();

CREATE OR REPLACE FUNCTION medexa_note_section_signed_parent_immutable()
RETURNS trigger AS $$
DECLARE
  parent_status text;
  parent_signed_at timestamptz;
BEGIN
  SELECT status, signed_at INTO parent_status, parent_signed_at
  FROM consultation_note
  WHERE id = COALESCE(NEW.note_id, OLD.note_id);

  IF parent_status = 'SIGNED' OR parent_signed_at IS NOT NULL THEN
    RAISE EXCEPTION 'note_section is immutable when parent consultation note is signed';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_note_section_signed_parent_update ON "note_section";
CREATE TRIGGER trg_note_section_signed_parent_update
  BEFORE UPDATE ON "note_section"
  FOR EACH ROW EXECUTE PROCEDURE medexa_note_section_signed_parent_immutable();

DROP TRIGGER IF EXISTS trg_note_section_signed_parent_delete ON "note_section";
CREATE TRIGGER trg_note_section_signed_parent_delete
  BEFORE DELETE ON "note_section"
  FOR EACH ROW EXECUTE PROCEDURE medexa_note_section_signed_parent_immutable();

CREATE OR REPLACE FUNCTION medexa_service_order_signed_parent_legal_immutable()
RETURNS trigger AS $$
DECLARE
  parent_signed boolean;
BEGIN
  IF OLD.note_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT (status = 'SIGNED' OR signed_at IS NOT NULL)
  INTO parent_signed
  FROM consultation_note
  WHERE id = OLD.note_id;

  IF parent_signed AND (
    NEW.code IS DISTINCT FROM OLD.code OR
    NEW.started_at IS DISTINCT FROM OLD.started_at OR
    NEW.ended_at IS DISTINCT FROM OLD.ended_at OR
    NEW.units IS DISTINCT FROM OLD.units OR
    NEW.performed_at IS DISTINCT FROM OLD.performed_at
  ) THEN
    RAISE EXCEPTION 'service_order legal fields are immutable after consultation note signature';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_service_order_signed_parent_legal_update ON "service_order";
CREATE TRIGGER trg_service_order_signed_parent_legal_update
  BEFORE UPDATE ON "service_order"
  FOR EACH ROW EXECUTE PROCEDURE medexa_service_order_signed_parent_legal_immutable();

ALTER TYPE "QueryStatus" ADD VALUE IF NOT EXISTS 'Answered';

ALTER TABLE documentation_query
  DROP CONSTRAINT IF EXISTS chk_documentation_query_answered_fields;

ALTER TABLE documentation_query
  ADD CONSTRAINT chk_documentation_query_answered_fields
  CHECK (
    status::text <> 'Answered'
    OR (response_note_id IS NOT NULL AND responded_at IS NOT NULL)
  );

ALTER TABLE documentation_query
  DROP CONSTRAINT IF EXISTS chk_documentation_query_closed_fields;

ALTER TABLE documentation_query
  ADD CONSTRAINT chk_documentation_query_closed_fields
  CHECK (
    status::text <> 'Closed'
    OR closed_at IS NOT NULL
  );

CREATE OR REPLACE FUNCTION medexa_addendum_submitted_immutable()
RETURNS trigger AS $$
BEGIN
  IF OLD.note_kind = 'ADDENDUM' AND OLD.status = 'SUBMITTED' THEN
    RAISE EXCEPTION 'addendum consultation_note is immutable after submission';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_addendum_submitted_immutable ON "consultation_note";
CREATE TRIGGER trg_addendum_submitted_immutable
  BEFORE UPDATE ON "consultation_note"
  FOR EACH ROW EXECUTE PROCEDURE medexa_addendum_submitted_immutable();

CREATE OR REPLACE FUNCTION medexa_note_section_addendum_submitted_immutable()
RETURNS trigger AS $$
DECLARE
  parent_kind text;
  parent_status text;
BEGIN
  SELECT note_kind, status INTO parent_kind, parent_status
  FROM consultation_note
  WHERE id = COALESCE(NEW.note_id, OLD.note_id);

  IF parent_kind = 'ADDENDUM' AND parent_status = 'SUBMITTED' THEN
    RAISE EXCEPTION 'note_section is immutable when parent addendum is submitted';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_note_section_addendum_submitted_update ON "note_section";
CREATE TRIGGER trg_note_section_addendum_submitted_update
  BEFORE UPDATE ON "note_section"
  FOR EACH ROW EXECUTE PROCEDURE medexa_note_section_addendum_submitted_immutable();

DROP TRIGGER IF EXISTS trg_note_section_addendum_submitted_delete ON "note_section";
CREATE TRIGGER trg_note_section_addendum_submitted_delete
  BEFORE DELETE ON "note_section"
  FOR EACH ROW EXECUTE PROCEDURE medexa_note_section_addendum_submitted_immutable();

SELECT set_config('app.tenant_id', '00000000-0000-0000-0000-000000000000', true);

CREATE TABLE IF NOT EXISTS "rcm_pipeline_handoff" (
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

CREATE UNIQUE INDEX IF NOT EXISTS "rcm_pipeline_handoff_idempotency_key_key"
  ON "rcm_pipeline_handoff"("idempotency_key");
CREATE UNIQUE INDEX IF NOT EXISTS "uniq_rcm_handoff_tenant_case"
  ON "rcm_pipeline_handoff"("tenant_id", "case_id");
CREATE INDEX IF NOT EXISTS "rcm_pipeline_handoff_tenant_id_status_created_at_idx"
  ON "rcm_pipeline_handoff"("tenant_id", "status", "created_at");

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'rcm_pipeline_handoff_tenant_id_fkey'
  ) THEN
    ALTER TABLE "rcm_pipeline_handoff"
      ADD CONSTRAINT "rcm_pipeline_handoff_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'rcm_pipeline_handoff_case_id_fkey'
  ) THEN
    ALTER TABLE "rcm_pipeline_handoff"
      ADD CONSTRAINT "rcm_pipeline_handoff_case_id_fkey"
      FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'rcm_pipeline_handoff_consultation_note_id_fkey'
  ) THEN
    ALTER TABLE "rcm_pipeline_handoff"
      ADD CONSTRAINT "rcm_pipeline_handoff_consultation_note_id_fkey"
      FOREIGN KEY ("consultation_note_id") REFERENCES "consultation_note"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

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