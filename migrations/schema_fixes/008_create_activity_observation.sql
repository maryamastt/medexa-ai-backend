-- Phase 0 corrective migration
-- LLD §3.9.2 pp73–74 — activity_observation
-- Depends on: 006_create_referral.sql, 007_create_ref_observation_code.sql

CREATE TABLE IF NOT EXISTS activity_observation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  service_line_id uuid NULL REFERENCES service_line(id),
  referral_id uuid NULL REFERENCES referral(id),
  obs_type text NOT NULL,
  code text NOT NULL REFERENCES ref_observation_code(code),
  value text NULL,
  value_type text NULL,
  file_s3_key text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_activity_observation_owner CHECK (
    service_line_id IS NOT NULL OR referral_id IS NOT NULL
  )
);

CREATE INDEX IF NOT EXISTS idx_activity_observation_tenant_service_line
  ON activity_observation (tenant_id, service_line_id);
CREATE INDEX IF NOT EXISTS idx_activity_observation_referral
  ON activity_observation (referral_id);

COMMENT ON TABLE activity_observation IS
  'LLD §3.9.2 Observation element on claim/prior/referral/eRx activities';
COMMENT ON COLUMN activity_observation.obs_type IS
  'Observation.Type per BRVR ECL-VR-031';
