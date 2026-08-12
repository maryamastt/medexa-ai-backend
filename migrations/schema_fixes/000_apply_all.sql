-- Apply all Phase 0 schema fixes in order (idempotent where possible).
-- Usage (psql):
--   \i migrations/schema_fixes/000_apply_all.sql

\ir 001_add_patient_passport_city.sql
\ir 002_create_ref_benefit_package.sql
\ir 003_add_coverage_person_register_fields.sql
\ir 004_add_service_line_prior_authorization_id.sql
\ir 005_add_resubmission_eclaim_fields.sql
\ir 006_create_referral.sql
\ir 007_create_ref_observation_code.sql
\ir 008_create_activity_observation.sql
\ir 009_add_patient_mrn_index.sql
\ir 010_extend_eclaim_transaction_type_comment.sql
\ir 011_add_dict_cpt_time_fields.sql
\ir 012_service_order_constraints.sql
\ir 013_consultation_note_constraints.sql
\ir 014_documentation_query_and_eligibility_indexes.sql
\ir 015_rls_new_tenant_tables.sql
