-- Phase 0 corrective migration
-- LLD §3.9.4 p75 — Observation Values code set (global, no RLS)

CREATE TABLE IF NOT EXISTS ref_observation_code (
  code text PRIMARY KEY,
  description text NOT NULL,
  value_type text NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE ref_observation_code IS
  'LLD §3.9.4 eClaimLink Observation Values — global reference for activity_observation.code';
