-- Phase 0 corrective migration
-- LLD §3.3.18 pp62–63 — service_order measured duration + release/time CHECKs

-- Convert measured_minutes to GENERATED when possible (nullable column today).
DO $$
BEGIN
  -- Drop app-maintained column and replace with generated expression if not already generated.
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'service_order' AND column_name = 'measured_minutes'
      AND is_generated = 'NEVER'
  ) THEN
    ALTER TABLE service_order DROP COLUMN measured_minutes;
    ALTER TABLE service_order
      ADD COLUMN measured_minutes integer
      GENERATED ALWAYS AS (
        CASE
          WHEN started_at IS NULL OR ended_at IS NULL THEN NULL
          ELSE FLOOR(EXTRACT(EPOCH FROM (ended_at - started_at)) / 60)::integer
        END
      ) STORED;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_service_order_release_auth') THEN
    ALTER TABLE service_order ADD CONSTRAINT chk_service_order_release_auth
      CHECK (
        release_state <> 'Released'
        OR auth_requirement <> 'Required'
        OR authorization_number IS NOT NULL
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_service_order_patient_decision') THEN
    ALTER TABLE service_order ADD CONSTRAINT chk_service_order_patient_decision
      CHECK (patient_decision IS NULL OR patient_notified_at IS NOT NULL);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_service_order_time_span') THEN
    ALTER TABLE service_order ADD CONSTRAINT chk_service_order_time_span
      CHECK (
        is_time_based = false
        OR performed_at IS NULL
        OR (
          started_at IS NOT NULL
          AND ended_at IS NOT NULL
          AND ended_at > started_at
        )
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_service_order_tenant_visit
  ON service_order (tenant_id, visit_id);
CREATE INDEX IF NOT EXISTS idx_service_order_blocked
  ON service_order (tenant_id, release_state)
  WHERE release_state = 'Blocked';
CREATE INDEX IF NOT EXISTS idx_service_order_auth_request
  ON service_order (auth_request_id);
