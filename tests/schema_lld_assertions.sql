-- tests/schema_lld_assertions.sql
-- Run against a DB that has Django migrations applied (including claims 0005, claim_submission 0004).
-- Exits with RAISE if a required LLD Group D/H object is missing.

DO $$
DECLARE
  missing text := '';
BEGIN
  -- Required tables
  FOREACH missing IN ARRAY ARRAY[
    'patient','coverage','encounter','diagnosis','service_line','supporting_doc',
    'case','case_status_history','visit','consultation_note','note_section',
    'service_order','documentation_query','eligibility_check','eligibility_check_item',
    'eligibility_benefit','authorization_request','document_requirement','prior_auth_policy',
    'claim_submission','eclaim_payload','scrub_finding','resubmission',
    'activity_observation','ref_observation_code','ref_benefit_package','referral',
    'payer','tpa','dict_cpt','dict_icd10cm','brvr_rule','audit_event','provenance'
  ]
  LOOP
    IF to_regclass(format('public.%I', missing)) IS NULL THEN
      RAISE EXCEPTION 'MISSING TABLE: %', missing;
    END IF;
  END LOOP;

  -- Critical columns
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name='patient' AND column_name='passport_number_enc'
  ) THEN RAISE EXCEPTION 'patient.passport_number_enc missing'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name='patient' AND column_name='city'
  ) THEN RAISE EXCEPTION 'patient.city missing'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name='coverage' AND column_name='package_name'
  ) THEN RAISE EXCEPTION 'coverage.package_name missing'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name='service_line' AND column_name='prior_authorization_id'
  ) THEN RAISE EXCEPTION 'service_line.prior_authorization_id missing'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name='resubmission' AND column_name='resubmission_type'
  ) THEN RAISE EXCEPTION 'resubmission.resubmission_type missing'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name='eligibility_check' AND column_name='visit_id'
  ) THEN RAISE EXCEPTION 'eligibility_check.visit_id missing'; END IF;

  -- PHI encryption columns present (not plaintext emirates_id)
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name='patient' AND column_name='emirates_id'
  ) AND NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name='patient' AND column_name='emirates_id_enc'
  ) THEN
    RAISE EXCEPTION 'patient uses plaintext emirates_id without enc column';
  END IF;

  -- Uniques
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'patient'::regclass AND contype = 'u'
      AND pg_get_constraintdef(oid) ILIKE '%emirates_id_hash%'
  ) THEN
    RAISE EXCEPTION 'patient UNIQUE(tenant_id, emirates_id_hash) missing';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'claim_submission'::regclass AND contype = 'u'
      AND pg_get_constraintdef(oid) ILIKE '%claim_id%'
  ) THEN
    RAISE EXCEPTION 'claim_submission UNIQUE(tenant_id, claim_id) missing';
  END IF;

  -- RLS on key tenant tables
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname='public' AND c.relname='claim_submission' AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'claim_submission RLS not enabled';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname='public' AND c.relname='activity_observation' AND c.relrowsecurity
  ) THEN
    RAISE EXCEPTION 'activity_observation RLS not enabled';
  END IF;

  -- Global refs must NOT have tenant_id
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name='payer' AND column_name='tenant_id'
  ) THEN RAISE EXCEPTION 'payer unexpectedly has tenant_id'; END IF;

  RAISE NOTICE 'schema_lld_assertions: PASS';
END $$;
