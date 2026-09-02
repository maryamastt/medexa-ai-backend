-- WP-172 DOD: DictCpt time-based metadata, DB-generated measured_minutes, CHECK constraints.
BEGIN;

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

COMMIT;
