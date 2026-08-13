-- validated_schema.sql
-- DOCUMENTATION ONLY — end-state Group D/H relational shape AFTER Phase 0 corrections.
-- Do NOT use this file to DROP/recreate a live database.
-- Authoritative schema changes are applied via Django migrations (manage.py migrate).

-- Global reference (no tenant_id / no RLS)
-- payer, tpa, dict_cpt(+time_unit_minutes,time_minimum_minutes), dict_icd10cm,
-- dict_ddc, dict_irdrg, denial_code, brvr_rule, prior_auth_policy,
-- ref_benefit_package, ref_observation_code

CREATE TABLE IF NOT EXISTS ref_benefit_package (
  code text PRIMARY KEY,
  description text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ref_observation_code (
  code text PRIMARY KEY,
  description text NOT NULL,
  value_type text NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- patient (LLD §3.3.2 + §3.9.3)
-- emirates_id_enc bytea NOT NULL
-- emirates_id_hash text NOT NULL
-- UNIQUE(tenant_id, emirates_id_hash)
-- INDEX(tenant_id, mrn)
-- passport_number_enc bytea NULL
-- city text NULL
-- + base PHI/audit columns

-- coverage (LLD §3.3.2 + §3.9.3)
-- member_id_enc/hash, policy_number_enc, plan_name, …
-- contract, package_name → ref_benefit_package(code)
-- policy_start_date, renewal_date, expiry_date, gross_premium_aed
-- policy_holder, company_id, relation, relation_to
-- UNIQUE(tenant_id, payer_id, member_id_hash)

-- case (LLD §3.3.4 + §3.3.18)
-- review_status, submission_status, decision_status, billing_status, payment_status
-- workflow_step, status (derived), visit_id NOT NULL, consultation_note_id NOT NULL

-- eligibility_check (LLD §3.3.5 amended §3.3.18)
-- visit_id NOT NULL, case_id NULL, department NOT NULL, outcome NOT NULL

-- service_line (LLD §3.3.3 + §3.9.3)
-- prior_authorization_id text NULL
-- activity_id text  -- IMPLEMENTATION EXTENSION (remittance correlation); retain

-- claim_submission / eclaim_payload / scrub_finding / resubmission (§3.3.7 + §3.9.3)
-- eclaim_payload.xml_s3_key (XML not in-row)
-- transaction_type IN (Claim.Submission, Prior.Request, Remittance.Advice,
--   Person.Register, Electronic.Referral, eRx.Request)
-- resubmission.resubmission_type IN (Correction, InternalComplaint)
-- resubmission.comment, attachment_s3_key

CREATE TABLE IF NOT EXISTS referral (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  patient_id uuid NOT NULL,
  referral_ref text NOT NULL,
  referral_type text NOT NULL,
  payer_id uuid NULL,
  start_at timestamptz NULL,
  end_at timestamptz NULL,
  clinician_id text NULL,
  specialty_code text NULL,
  previous_referral_ref text NULL,
  diagnosis_code text NULL,
  fhir_servicerequest_id text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by varchar(128) NOT NULL DEFAULT '',
  updated_by varchar(128) NOT NULL DEFAULT '',
  deleted_at timestamptz NULL
);

CREATE TABLE IF NOT EXISTS activity_observation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  service_line_id uuid NULL,
  referral_id uuid NULL,
  obs_type text NOT NULL,
  code text NOT NULL,
  value text NULL,
  value_type text NULL,
  file_s3_key text NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (service_line_id IS NOT NULL OR referral_id IS NOT NULL)
);

-- audit_event: append-only hash chain UNIQUE(tenant_id, sequence)
-- provenance: polymorphic resource_id, optional model_invocation_id

-- Entity vs API submission status mapping (do not collapse in DB):
--   DB claim_submission.status: Scrubbing | Submitted | Acknowledged | Rejected
--   API surface: DRAFT | SCRUB_FAILED | SUBMITTED | SUBMITTED_ACKNOWLEDGED | REJECTED | RESUBMITTED
