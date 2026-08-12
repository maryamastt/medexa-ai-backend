-- Phase 0 corrective migration
-- LLD §3.9.2 pp72–73 — referral (Electronic.Referral)
-- Minimal table so activity_observation.referral_id can FK correctly.
-- Not a full Group R feature build — schema conformance only.

CREATE TABLE IF NOT EXISTS referral (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenant(id),
  patient_id uuid NOT NULL REFERENCES patient(id),
  referral_ref text NOT NULL,
  referral_type text NOT NULL,
  payer_id uuid NULL REFERENCES payer(id),
  start_at timestamptz NULL,
  end_at timestamptz NULL,
  clinician_id text NULL,
  specialty_code text NULL,
  previous_referral_ref text NULL,
  diagnosis_code text NULL REFERENCES dict_icd10cm(code),
  fhir_servicerequest_id text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by varchar(128) NOT NULL DEFAULT '',
  updated_by varchar(128) NOT NULL DEFAULT '',
  deleted_at timestamptz NULL
);

CREATE INDEX IF NOT EXISTS idx_referral_tenant_patient
  ON referral (tenant_id, patient_id);

COMMENT ON TABLE referral IS 'LLD §3.9.2 Electronic.Referral — tenant-scoped';
