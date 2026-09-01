CREATE EXTENSION IF NOT EXISTS vector;
-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "ClaimSubmissionStatus" AS ENUM ('Scrubbing', 'Submitted', 'Acknowledged', 'Rejected');

-- CreateEnum
CREATE TYPE "CaseSubmissionStatus" AS ENUM ('NotReady', 'Ready', 'Submitted', 'Acknowledged', 'Rejected');

-- CreateEnum
CREATE TYPE "EclaimTransactionType" AS ENUM ('Claim.Submission', 'Prior.Request', 'Remittance.Advice', 'Person.Register', 'Electronic.Referral', 'eRx.Request');

-- CreateEnum
CREATE TYPE "ResubmissionStatus" AS ENUM ('Submitted', 'Acknowledged', 'Rejected');

-- CreateEnum
CREATE TYPE "ResubmissionType" AS ENUM ('Correction', 'InternalComplaint');

-- CreateEnum
CREATE TYPE "ScrubSeverity" AS ENUM ('Blocker', 'Warning');

-- CreateEnum
CREATE TYPE "PreAuthDecision" AS ENUM ('Approve', 'Deny', 'Partial');

-- CreateEnum
CREATE TYPE "DiagnosisType" AS ENUM ('Principal', 'Secondary', 'Admitting');

-- CreateEnum
CREATE TYPE "ActivityCodeSystem" AS ENUM ('CPT', 'DHA', 'DDC');

-- CreateEnum
CREATE TYPE "EncounterType" AS ENUM ('Outpatient', 'Inpatient', 'Emergency', 'DayCase');

-- CreateEnum
CREATE TYPE "DocumentKind" AS ENUM ('REFERRAL_LETTER', 'LAB_REPORT', 'IMAGING', 'CLINICAL_NOTES', 'CONSENT');

-- CreateEnum
CREATE TYPE "DocumentScanStatus" AS ENUM ('PENDING_SCAN', 'CLEAN', 'QUARANTINED');

-- CreateEnum
CREATE TYPE "CaseStatus" AS ENUM ('Pending', 'Approved', 'Overridden', 'Escalated');

-- CreateEnum
CREATE TYPE "QueryStatus" AS ENUM ('Open', 'Closed');

-- CreateEnum
CREATE TYPE "EligibilityOutcome" AS ENUM ('Pending', 'Eligible', 'Ambiguous', 'NotEligible', 'Bypassed');

-- CreateTable
CREATE TABLE "tenant" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "facility_license" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),
    "slug" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "region" TEXT NOT NULL DEFAULT 'me-central-1',
    "kms_key_arn" TEXT,
    "settings" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "tenant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_event" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "topic" VARCHAR(128) NOT NULL,
    "payload" JSONB NOT NULL,
    "published" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "outbox_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payer" (
    "id" UUID NOT NULL,
    "payer_code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "license" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),
    "type" VARCHAR(32) NOT NULL DEFAULT 'INSURANCE',

    CONSTRAINT "payer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tpa" (
    "id" UUID NOT NULL,
    "tpa_code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "tpa_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coverage" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "payer_id" UUID NOT NULL,
    "tpa_id" UUID,
    "member_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),
    "patient_id" UUID NOT NULL,
    "member_id_enc" BYTEA NOT NULL,
    "member_id_hash" TEXT NOT NULL,
    "policy_number_enc" BYTEA,
    "plan_name" TEXT,
    "coverage_type" TEXT,
    "network_status" VARCHAR(32) NOT NULL DEFAULT 'UNKNOWN',
    "effective_from" DATE,
    "effective_to" DATE,
    "deductible_aed" DECIMAL(12,2),
    "deductible_remaining_aed" DECIMAL(12,2),
    "referral_required" BOOLEAN,
    "status" VARCHAR(32) NOT NULL DEFAULT 'UNKNOWN',
    "fhir_coverage_id" TEXT,
    "contract" TEXT,
    "package_name" TEXT,
    "policy_start_date" DATE,
    "renewal_date" DATE,
    "expiry_date" DATE,
    "gross_premium_aed" DECIMAL(12,2),
    "policy_holder" TEXT,
    "company_id" TEXT,
    "relation" TEXT,
    "relation_to" TEXT,
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',

    CONSTRAINT "coverage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "visit" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "eligibility_state" "EligibilityOutcome" NOT NULL DEFAULT 'Pending',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),
    "patient_id" UUID NOT NULL,
    "facility_id" TEXT NOT NULL,
    "department" TEXT NOT NULL,
    "department_key" VARCHAR(128) NOT NULL DEFAULT '',
    "registered_on" DATE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requested_cpt_code" VARCHAR(32) NOT NULL DEFAULT '',
    "service_description" VARCHAR(600) NOT NULL DEFAULT '',
    "benefit_category" VARCHAR(128) NOT NULL DEFAULT '',
    "service_context_source" VARCHAR(32) NOT NULL DEFAULT 'MANUAL',
    "visit_type" VARCHAR(32) NOT NULL,
    "emirates_id_enc" BYTEA,
    "emirates_id_hash" TEXT,
    "coverage_id" UUID,
    "checked_in_at" TIMESTAMP(3) NOT NULL,
    "checked_in_by" UUID NOT NULL,
    "bypass_reason" TEXT,
    "bypass_reconciled_at" TIMESTAMP(3),
    "eligibility_reference" VARCHAR(128),
    "identity_verification_ref" VARCHAR(255),
    "closed_at" TIMESTAMP(3),
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',

    CONSTRAINT "visit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "patient" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "mrn" TEXT NOT NULL,
    "emirates_id" TEXT,
    "full_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),
    "emirates_id_enc" BYTEA NOT NULL,
    "emirates_id_hash" TEXT NOT NULL,
    "full_name_enc" BYTEA NOT NULL,
    "date_of_birth" DATE,
    "gender" VARCHAR(32),
    "nationality" TEXT,
    "contact_phone_enc" BYTEA,
    "contact_email" TEXT,
    "passport_number_enc" BYTEA,
    "city" TEXT,
    "fhir_patient_id" TEXT,
    "source" VARCHAR(32) NOT NULL DEFAULT 'SCRIBE',
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',

    CONSTRAINT "patient_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "encounter" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID,
    "visit_id" UUID,
    "coverage_id" UUID,
    "case_id" UUID,
    "facility_id" TEXT NOT NULL DEFAULT '',
    "clinician_id" TEXT NOT NULL DEFAULT '',
    "encounter_type" "EncounterType" NOT NULL DEFAULT 'Outpatient',
    "start_at" TIMESTAMP(3) NOT NULL,
    "end_at" TIMESTAMP(3),
    "attested_at" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),
    "created_by" TEXT NOT NULL DEFAULT '',
    "updated_by" TEXT NOT NULL DEFAULT '',
    "presenting_complaint_enc" BYTEA,
    "fhir_encounter_id" TEXT,

    CONSTRAINT "encounter_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "documentation_query" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "QueryStatus" NOT NULL DEFAULT 'Open',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "note_id" UUID NOT NULL,
    "question" TEXT NOT NULL,
    "raised_by" UUID NOT NULL,
    "raised_at" TIMESTAMP(3) NOT NULL,
    "response_note_id" UUID,
    "responded_at" TIMESTAMP(3),
    "closed_at" TIMESTAMP(3),
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "documentation_query_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "case" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_ref" TEXT NOT NULL,
    "payer_id" UUID NOT NULL,
    "coverage_id" UUID,
    "visit_id" UUID,
    "patient_id" UUID,
    "encounter_id" UUID,
    "status" "CaseStatus" NOT NULL DEFAULT 'Pending',
    "submission_status" "CaseSubmissionStatus" NOT NULL DEFAULT 'NotReady',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),
    "created_by" TEXT NOT NULL DEFAULT '',
    "updated_by" TEXT NOT NULL DEFAULT '',
    "consultation_note_id" UUID NOT NULL,
    "service_summary" TEXT NOT NULL,
    "workflow_step" VARCHAR(32) NOT NULL DEFAULT 'ELIGIBILITY',
    "risk_level" VARCHAR(32) NOT NULL,
    "readiness_score" INTEGER NOT NULL,
    "agent_decision" VARCHAR(32) NOT NULL,
    "agent_explanation" TEXT NOT NULL,
    "rule_cited" UUID,
    "sla_minutes_remaining" INTEGER NOT NULL,
    "near_breach" BOOLEAN NOT NULL DEFAULT false,
    "shadow_mode" BOOLEAN NOT NULL DEFAULT false,
    "review_status" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    "decision_status" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    "billing_status" VARCHAR(32) NOT NULL DEFAULT 'NOT_STARTED',
    "payment_status" VARCHAR(32) NOT NULL DEFAULT 'NOT_DUE',
    "override_reason" JSONB,
    "eligibility_reference" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "case_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "diagnosis" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "encounter_id" UUID,
    "case_id" UUID,
    "code" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "type" "DiagnosisType" NOT NULL,
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "ordinal" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),
    "created_by" TEXT NOT NULL DEFAULT '',
    "updated_by" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "diagnosis_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_line" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "encounter_id" UUID,
    "case_id" UUID,
    "activity_id" TEXT NOT NULL DEFAULT '',
    "code" TEXT NOT NULL,
    "code_system" "ActivityCodeSystem" NOT NULL DEFAULT 'CPT',
    "description" TEXT NOT NULL,
    "quantity" DECIMAL(10,2) NOT NULL DEFAULT 1,
    "net_aed" DECIMAL(12,2) NOT NULL,
    "clinician_id" TEXT NOT NULL,
    "auth_required" BOOLEAN NOT NULL DEFAULT false,
    "doc_ready" BOOLEAN NOT NULL DEFAULT false,
    "prior_authorization_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),
    "created_by" TEXT NOT NULL DEFAULT '',
    "updated_by" TEXT NOT NULL DEFAULT '',
    "modifier" TEXT,
    "diagnosis_refs" JSONB NOT NULL DEFAULT '[]',
    "auth_decision" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    "requested_amount_aed" DECIMAL(12,2) NOT NULL,
    "approved_amount_aed" DECIMAL(12,2),

    CONSTRAINT "service_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "activity_observation" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "service_line_id" UUID NOT NULL,
    "obs_type" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "value" TEXT,
    "value_type" TEXT,
    "file_s3_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),
    "referral_id" UUID,

    CONSTRAINT "activity_observation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supporting_document" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "encounter_id" UUID NOT NULL,
    "case_id" UUID,
    "service_line_id" UUID,
    "kind" "DocumentKind" NOT NULL,
    "filename" TEXT NOT NULL,
    "mime_type" TEXT,
    "scan_status" "DocumentScanStatus" NOT NULL DEFAULT 'PENDING_SCAN',
    "s3_bucket" TEXT,
    "s3_key" TEXT,
    "size_bytes" INTEGER,
    "content_hash" TEXT,
    "uploaded_at" TIMESTAMP(3),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),
    "created_by" TEXT NOT NULL DEFAULT '',
    "updated_by" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "supporting_document_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_event" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID,
    "action" TEXT NOT NULL,
    "actor" TEXT NOT NULL DEFAULT '',
    "detail" TEXT NOT NULL DEFAULT '',
    "sequence" INTEGER NOT NULL DEFAULT 0,
    "content_hash" TEXT,
    "prev_hash" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason_category" TEXT,
    "reason_notes" TEXT,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "hash" BYTEA NOT NULL DEFAULT '\x',

    CONSTRAINT "audit_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "provenance" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "resource_type" TEXT NOT NULL,
    "resource_id" UUID NOT NULL,
    "source" TEXT NOT NULL,
    "agent" TEXT,
    "model_invocation_id" UUID,
    "rule_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provenance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "claim_submission" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "claim_id" TEXT NOT NULL,
    "payer_id" UUID NOT NULL,
    "tpa_id" UUID,
    "gross_aed" DECIMAL(12,2) NOT NULL,
    "patient_share_aed" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "net_aed" DECIMAL(12,2) NOT NULL,
    "status" "ClaimSubmissionStatus" NOT NULL DEFAULT 'Scrubbing',
    "scrub_flags" INTEGER NOT NULL DEFAULT 0,
    "disposition_flag" TEXT NOT NULL DEFAULT 'PRODUCTION',
    "payment_reference" TEXT,
    "submitted_at" TIMESTAMP(3),
    "acknowledged_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),
    "created_by" TEXT NOT NULL DEFAULT '',
    "updated_by" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "claim_submission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eclaim_payload" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "claim_submission_id" UUID NOT NULL,
    "transaction_type" "EclaimTransactionType" NOT NULL,
    "sender_id" TEXT NOT NULL,
    "receiver_id" TEXT NOT NULL,
    "payer_id" TEXT NOT NULL,
    "xml_s3_key" TEXT NOT NULL,
    "signature_ref" TEXT,
    "generated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),
    "created_by" TEXT NOT NULL DEFAULT '',
    "updated_by" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "eclaim_payload_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scrub_finding" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "claim_submission_id" UUID NOT NULL,
    "brvr_rule_id" TEXT NOT NULL,
    "object" TEXT NOT NULL,
    "element" TEXT,
    "message" TEXT NOT NULL,
    "severity" "ScrubSeverity" NOT NULL,
    "fix" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scrub_finding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "resubmission" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "claim_submission_id" UUID NOT NULL,
    "status" "ResubmissionStatus" NOT NULL DEFAULT 'Submitted',
    "corrected_decision" "PreAuthDecision" NOT NULL,
    "notes" TEXT,
    "resubmission_type" "ResubmissionType",
    "comment" TEXT,
    "attachment_s3_key" TEXT,
    "submitted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),
    "created_by" TEXT NOT NULL DEFAULT '',
    "updated_by" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "resubmission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brvr_rule" (
    "id" UUID NOT NULL,
    "ecl_vr_id" TEXT NOT NULL,
    "object" TEXT NOT NULL,
    "element" TEXT NOT NULL,
    "rule" TEXT NOT NULL,
    "transactions" JSONB NOT NULL DEFAULT '[]',
    "local" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "brvr_rule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "facility" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" VARCHAR(128) NOT NULL,
    "name" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "facility_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "app_user" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "cognito_sub" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "display_name" TEXT NOT NULL,
    "status" VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
    "mfa_enabled" BOOLEAN NOT NULL DEFAULT false,
    "last_login_at" TIMESTAMP(3),
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "app_user_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "role" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "scopes" JSONB NOT NULL DEFAULT '[]',
    "is_system" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "role_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_role" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "role_id" UUID NOT NULL,
    "assigned_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "assigned_by" UUID,

    CONSTRAINT "user_role_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "session" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token_jti" TEXT NOT NULL,
    "issued_at" TIMESTAMP(3) NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "ip" TEXT,
    "user_agent" TEXT,
    "revoked_at" TIMESTAMP(3),

    CONSTRAINT "session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "login_audit" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "user_id" UUID,
    "email_attempted" TEXT NOT NULL,
    "event" VARCHAR(32) NOT NULL,
    "ip" TEXT,
    "user_agent" TEXT,
    "reason" TEXT,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "login_audit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_record" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "key" VARCHAR(255) NOT NULL,
    "endpoint" VARCHAR(255) NOT NULL,
    "fingerprint" VARCHAR(64) NOT NULL,
    "state" VARCHAR(16) NOT NULL DEFAULT 'InProgress',
    "response_status" INTEGER,
    "response_body" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "idempotency_record_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "async_operation" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "operation_ref" VARCHAR(64) NOT NULL,
    "kind" VARCHAR(64) NOT NULL,
    "status" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    "resource_url" TEXT NOT NULL DEFAULT '',
    "status_url" TEXT NOT NULL DEFAULT '',
    "error" JSONB,
    "result" JSONB,
    "submitted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),

    CONSTRAINT "async_operation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dict_cpt" (
    "code" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "group_name" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "time_unit_minutes" INTEGER,
    "time_minimum_minutes" INTEGER,

    CONSTRAINT "dict_cpt_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "dict_icd10cm" (
    "code" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "dict_icd10cm_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "dict_ddc" (
    "code" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "dict_ddc_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "dict_irdrg" (
    "code" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "kind" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "dict_irdrg_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "denial_code" (
    "code" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "root_cause_family" VARCHAR(8) NOT NULL,
    "evidence_category" VARCHAR(100),
    "fwa_flag" BOOLEAN NOT NULL DEFAULT false,
    "payer_specific_note" TEXT,
    "effective_from" DATE,
    "effective_to" DATE,
    "imported_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "denial_code_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "ref_benefit_package" (
    "code" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ref_benefit_package_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "ref_observation_code" (
    "code" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "value_type" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ref_observation_code_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "regulatory_rule" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "category" VARCHAR(32) NOT NULL,
    "title" TEXT NOT NULL,
    "short_label" TEXT,
    "citation" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "full_text" TEXT NOT NULL,
    "deadline_days" INTEGER,
    "stages" JSONB,
    "penalty_aed" DECIMAL(12,2),
    "penalty_note" TEXT,
    "authority" VARCHAR(16) NOT NULL DEFAULT 'DHA',
    "custom" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "regulatory_rule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "resolution_category" (
    "id" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "rules_engine_change" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "resolution_category_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "drg_pricing" (
    "id" UUID NOT NULL,
    "irdrg_code" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "base_price_aed" DECIMAL(12,2) NOT NULL,
    "relative_weight" DECIMAL(6,3) NOT NULL,
    "avg_los_days" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "drg_pricing_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payer_playbook" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "payer_id" UUID NOT NULL,
    "summary" TEXT,
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "payer_playbook_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payer_insight" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "payer_id" UUID NOT NULL,
    "playbook_id" UUID,
    "text" TEXT NOT NULL,
    "kind" VARCHAR(32) NOT NULL,
    "learned_from" TEXT,
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "payer_insight_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payer_stats" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "payer_id" UUID NOT NULL,
    "period" TEXT NOT NULL,
    "approval_rate" DECIMAL(5,2),
    "denial_rate" DECIMAL(5,2),
    "avg_turnaround_mins" INTEGER,
    "computed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payer_stats_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scribe_session" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "encounter_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "clinician_id" UUID NOT NULL,
    "session_type" VARCHAR(20) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
    "stream_token" VARCHAR(255),
    "stream_expires_at" TIMESTAMP(3),
    "audio_bucket_key" VARCHAR(512),
    "audio_duration_seconds" INTEGER,
    "transcript_raw" TEXT,
    "transcript_cleaned" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "scribe_session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consultation_note" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "visit_id" UUID NOT NULL,
    "encounter_id" UUID NOT NULL,
    "scribe_session_id" UUID,
    "case_id" UUID,
    "parent_note_id" UUID,
    "note_kind" VARCHAR(32) NOT NULL DEFAULT 'CONSULTATION',
    "status" VARCHAR(32) NOT NULL DEFAULT 'DRAFT',
    "signed_at" TIMESTAMP(3),
    "signed_by" UUID,
    "signer_licence_id" TEXT,
    "content_hash" BYTEA,
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "consultation_note_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "note_section" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "note_id" UUID NOT NULL,
    "section" VARCHAR(32) NOT NULL,
    "body_enc" BYTEA NOT NULL,
    "structured" JSONB NOT NULL DEFAULT '{}',
    "authored_by" UUID NOT NULL,
    "ai_assisted" BOOLEAN NOT NULL DEFAULT false,
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "note_section_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "service_order" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "visit_id" UUID NOT NULL,
    "encounter_id" UUID NOT NULL,
    "note_id" UUID,
    "code" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "ordered_by" UUID NOT NULL,
    "ordered_at" TIMESTAMP(3) NOT NULL,
    "auth_requirement" VARCHAR(32) NOT NULL DEFAULT 'UnableToDetermine',
    "authorization_number" TEXT,
    "release_state" VARCHAR(32) NOT NULL DEFAULT 'Blocked',
    "patient_notified_at" TIMESTAMP(3),
    "patient_decision" VARCHAR(32),
    "is_time_based" BOOLEAN NOT NULL DEFAULT false,
    "started_at" TIMESTAMP(3),
    "ended_at" TIMESTAMP(3),
    "measured_minutes" INTEGER,
    "units" INTEGER,
    "performed_at" TIMESTAMP(3),
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "service_order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eligibility_check" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "visit_id" UUID NOT NULL,
    "case_id" UUID,
    "coverage_id" UUID,
    "agent_run_id" UUID,
    "department" TEXT NOT NULL,
    "outcome" VARCHAR(32) NOT NULL,
    "status" VARCHAR(32) NOT NULL DEFAULT 'DRAFT',
    "verification_method" TEXT NOT NULL,
    "network_status" VARCHAR(32) NOT NULL DEFAULT 'UNKNOWN',
    "effective_from" DATE,
    "effective_to" DATE,
    "deductible_aed" DECIMAL(12,2),
    "deductible_remaining_aed" DECIMAL(12,2),
    "referral_required" BOOLEAN,
    "auth_required" BOOLEAN,
    "uncertain_fields" JSONB NOT NULL DEFAULT '[]',
    "confidence_score" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    "missing_information" JSONB NOT NULL DEFAULT '[]',
    "explanation" TEXT NOT NULL DEFAULT '',
    "payer_stated_reason" TEXT NOT NULL DEFAULT '',
    "source" VARCHAR(32) NOT NULL DEFAULT 'RULES_ONLY',
    "readiness_score" INTEGER NOT NULL DEFAULT 0,
    "score_factors" JSONB NOT NULL DEFAULT '[]',
    "recommendation" TEXT NOT NULL DEFAULT '',
    "retry_metadata" JSONB NOT NULL DEFAULT '{}',
    "requested_cpt_code" VARCHAR(32) NOT NULL DEFAULT '',
    "service_description" VARCHAR(600) NOT NULL DEFAULT '',
    "benefit_category" VARCHAR(128) NOT NULL DEFAULT '',
    "advisory_context" JSONB NOT NULL DEFAULT '{}',
    "fhir_request_projection" JSONB NOT NULL DEFAULT '{}',
    "fhir_projection" JSONB NOT NULL DEFAULT '{}',
    "operation_id" UUID,
    "idempotency_key" VARCHAR(255),
    "is_current" BOOLEAN NOT NULL DEFAULT true,
    "resolved_by_id" UUID,
    "resolution_note" TEXT NOT NULL DEFAULT '',
    "fhir_coverageeligibilityresponse_id" TEXT,
    "requested_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "eligibility_check_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eligibility_check_item" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "eligibility_check_id" UUID NOT NULL,
    "check_type" VARCHAR(32) NOT NULL,
    "result" VARCHAR(32) NOT NULL,
    "rule_applied" UUID,
    "detail" TEXT,
    "rule_text" VARCHAR(255) NOT NULL DEFAULT '',
    "evidence" JSONB NOT NULL DEFAULT '{}',
    "failure_reason" TEXT NOT NULL DEFAULT '',
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "eligibility_check_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eligibility_benefit" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "eligibility_check_id" UUID NOT NULL,
    "category" TEXT NOT NULL,
    "covered" BOOLEAN NOT NULL,
    "copay_aed" DECIMAL(12,2),
    "coinsurance_pct" DECIMAL(5,2),
    "limit_aed" DECIMAL(12,2),
    "remaining_aed" DECIMAL(12,2),
    "note" TEXT,
    "source_reference" VARCHAR(255) NOT NULL DEFAULT '',
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "eligibility_benefit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eligibility_candidate" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "eligibility_check_id" UUID NOT NULL,
    "reference" VARCHAR(128) NOT NULL,
    "label" VARCHAR(255) NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "eligibility_candidate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eligibility_routing_intent" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "eligibility_check_id" UUID NOT NULL,
    "visit_id" UUID NOT NULL,
    "route" VARCHAR(32) NOT NULL,
    "status" VARCHAR(32) NOT NULL,
    "reason" TEXT NOT NULL DEFAULT '',
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "eligibility_routing_intent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eligibility_bypass" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "visit_id" UUID NOT NULL,
    "bypass_check_id" UUID NOT NULL,
    "justification" TEXT NOT NULL,
    "authorized_by" UUID NOT NULL,
    "bypassed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reconciled_at" TIMESTAMP(3),
    "reconciliation_check_id" UUID,
    "financial_disposition" VARCHAR(32) NOT NULL DEFAULT '',
    "financial_note" TEXT NOT NULL DEFAULT '',
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "eligibility_bypass_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eligibility_review" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "visit_id" UUID NOT NULL,
    "eligibility_check_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "priority" VARCHAR(16) NOT NULL DEFAULT 'NORMAL',
    "status" VARCHAR(16) NOT NULL DEFAULT 'OPEN',
    "reviewer_id" UUID,
    "decision" VARCHAR(32) NOT NULL DEFAULT '',
    "explanation" TEXT NOT NULL DEFAULT '',
    "resolved_at" TIMESTAMP(3),
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "eligibility_review_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "authorization_request" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "service_order_id" UUID NOT NULL,
    "requirement" VARCHAR(32) NOT NULL,
    "review_status" VARCHAR(32) NOT NULL DEFAULT 'Pending',
    "submission_status" VARCHAR(32) NOT NULL DEFAULT 'NotReady',
    "payer_decision" VARCHAR(32) NOT NULL DEFAULT 'Pending',
    "decision_code" VARCHAR(64),
    "readiness_score" INTEGER,
    "version" INTEGER NOT NULL DEFAULT 1,
    "e_tag" UUID NOT NULL,
    "expires_at" TIMESTAMP(3),
    "approval_likelihood" INTEGER,
    "top_factors" JSONB NOT NULL DEFAULT '[]',
    "missing_documents" JSONB NOT NULL DEFAULT '[]',
    "necessity_narrative" TEXT NOT NULL DEFAULT '',
    "fhir_claimresponse_id" TEXT,
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "authorization_request_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rule_layer_result" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "authorization_request_id" UUID NOT NULL,
    "layer" VARCHAR(32) NOT NULL,
    "outcome" VARCHAR(32) NOT NULL,
    "source_register" VARCHAR(64) NOT NULL,
    "rule_key" VARCHAR(128) NOT NULL,
    "version" VARCHAR(32),
    "effective_date" TIMESTAMP(3),
    "override_status" VARCHAR(32),
    "inputs_given" JSONB,
    "reason" TEXT NOT NULL DEFAULT '',
    "evaluated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),
    "ruleId" UUID,
    "ruleVersionId" UUID,

    CONSTRAINT "rule_layer_result_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_requirement" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "authorization_request_id" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "kind" VARCHAR(32) NOT NULL DEFAULT 'Other',
    "state" VARCHAR(32) NOT NULL DEFAULT 'Missing',
    "note" TEXT,
    "required_by" JSONB,
    "supporting_doc_id" UUID,
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "document_requirement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "preauth_review" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "authorization_request_id" UUID NOT NULL,
    "actor_id" UUID NOT NULL,
    "decision" VARCHAR(32) NOT NULL,
    "rationale" TEXT,
    "task_token" TEXT,
    "reviewed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "preauth_review_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "prior_auth_policy" (
    "id" UUID NOT NULL,
    "payer" TEXT NOT NULL DEFAULT '',
    "service_code" TEXT NOT NULL,
    "service_label" TEXT NOT NULL,
    "requirement" VARCHAR(32) NOT NULL,
    "condition" TEXT,
    "condition_effect" VARCHAR(32),
    "manual_verification_contact" TEXT,
    "required_docs" JSONB NOT NULL DEFAULT '[]',
    "policy_ref" TEXT NOT NULL,
    "status" VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
    "effective_from" DATE,
    "effective_to" DATE,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "prior_auth_policy_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "case_status_history" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "field_changed" VARCHAR(32) NOT NULL,
    "from_value" TEXT,
    "to_value" TEXT NOT NULL,
    "actor" TEXT NOT NULL,
    "reason_category" TEXT,
    "reason_notes" TEXT,
    "changed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "case_status_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "supporting_doc" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "filename" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "state" VARCHAR(32) NOT NULL DEFAULT 'PROVIDED',
    "s3_key" TEXT,
    "mime_type" TEXT,
    "uploaded_at" TIMESTAMP(3),
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "supporting_doc_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "referral" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "referral_ref" TEXT NOT NULL,
    "referral_type" TEXT NOT NULL,
    "payer_id" UUID,
    "start_at" TIMESTAMP(3),
    "end_at" TIMESTAMP(3),
    "clinician_id" TEXT,
    "specialty_code" TEXT,
    "previous_referral_ref" TEXT,
    "diagnosis_code" TEXT,
    "fhir_servicerequest_id" TEXT,
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "referral_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stay" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID NOT NULL,
    "coverage_id" UUID NOT NULL,
    "payer" TEXT NOT NULL,
    "admission_type" VARCHAR(32) NOT NULL,
    "ward_type" VARCHAR(32) NOT NULL,
    "status" VARCHAR(32) NOT NULL DEFAULT 'PENDING_ADMISSION_AUTH',
    "risk_level" VARCHAR(32) NOT NULL,
    "readiness_score" INTEGER NOT NULL,
    "drg_code" TEXT,
    "drg_price_aed" DECIMAL(12,2),
    "los_days" INTEGER,
    "admitted_at" TIMESTAMP(3),
    "discharged_at" TIMESTAMP(3),
    "agent_decision" VARCHAR(32) NOT NULL,
    "review_status" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    "submission_status" VARCHAR(32) NOT NULL DEFAULT 'NOT_READY',
    "payer_decision" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    "claim_adjudication" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "stay_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admission_info" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "stay_id" UUID NOT NULL,
    "admission_type" VARCHAR(32) NOT NULL,
    "ward_type" VARCHAR(32) NOT NULL,
    "admitting_diagnosis" TEXT NOT NULL,
    "room_number" TEXT,
    "expected_los_days" INTEGER NOT NULL,
    "attending_clinician_id" TEXT NOT NULL,
    "admission_date" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "admission_info_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "concurrent_review" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "stay_id" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "due_date" DATE NOT NULL,
    "preparation_status" VARCHAR(32) NOT NULL DEFAULT 'DRAFT',
    "status" VARCHAR(32) NOT NULL DEFAULT 'DUE',
    "submission_status" VARCHAR(32) NOT NULL DEFAULT 'NOT_READY',
    "decision" VARCHAR(32),
    "payer_decision" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    "medical_necessity" TEXT,
    "continued_stay_justification" TEXT NOT NULL,
    "days_requested" INTEGER NOT NULL,
    "days_approved" INTEGER,
    "submitted_at" TIMESTAMP(3),
    "reviewed_at" TIMESTAMP(3),
    "reviewer_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "concurrent_review_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "discharge_summary" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "stay_id" UUID NOT NULL,
    "discharge_diagnosis" TEXT NOT NULL,
    "disposition" VARCHAR(32) NOT NULL,
    "drg_code" TEXT,
    "actual_los_days" INTEGER NOT NULL,
    "summary_text" TEXT,
    "recorded_at" TIMESTAMP(3) NOT NULL,
    "recorded_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "discharge_summary_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stay_coverage" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "stay_id" UUID NOT NULL,
    "member_id_enc" BYTEA NOT NULL,
    "policy_number_enc" BYTEA,
    "plan_name" TEXT,
    "coverage_type" TEXT,
    "network_status" VARCHAR(32) NOT NULL DEFAULT 'UNKNOWN',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stay_coverage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "remittance" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "claim_submission_id" UUID NOT NULL,
    "payment_reference" TEXT NOT NULL,
    "transaction_reference" TEXT,
    "id_payer" TEXT,
    "date_settlement" DATE NOT NULL,
    "xml_s3_key" TEXT NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "parse_status" VARCHAR(32) NOT NULL DEFAULT 'PARSED',
    "parse_error" TEXT,
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "remittance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "remit_line" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "remittance_id" UUID NOT NULL,
    "activity_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "net_aed" DECIMAL(12,2) NOT NULL,
    "payment_amount_aed" DECIMAL(12,2) NOT NULL,
    "variance_aed" DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    "denial_code" TEXT,
    "status" VARCHAR(32) NOT NULL,
    "service_line_id" UUID,
    "adjustment_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "remit_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reconciliation" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "claim_id" TEXT NOT NULL,
    "payer_id" UUID NOT NULL,
    "billed_aed" DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    "paid_aed" DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    "variance_aed" DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    "status" VARCHAR(32) NOT NULL DEFAULT 'UNMATCHED',
    "posted_at" TIMESTAMP(3),
    "remittance_id" UUID,
    "agent_decision_id" UUID,
    "investigation_status" VARCHAR(32) NOT NULL DEFAULT 'NONE',
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "reconciliation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "variance" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "reconciliation_id" UUID NOT NULL,
    "remit_line_id" UUID,
    "service_line_id" UUID,
    "amount_aed" DECIMAL(12,2) NOT NULL,
    "denial_code" TEXT,
    "reason" TEXT,
    "reason_code" VARCHAR(32) NOT NULL,
    "status" VARCHAR(32) NOT NULL DEFAULT 'INVESTIGATING',
    "owner_id" UUID,
    "due_at" TIMESTAMP(3),
    "resolved_aed" DECIMAL(12,2),
    "resolved_at" TIMESTAMP(3),
    "routed_to_appeal" BOOLEAN NOT NULL DEFAULT false,
    "appeal_id" UUID,
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "variance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recon_exception" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "reconciliation_id" UUID NOT NULL,
    "kind" VARCHAR(32) NOT NULL,
    "activity_id" TEXT NOT NULL DEFAULT '',
    "service_line_id" UUID,
    "remit_line_id" UUID,
    "status" VARCHAR(32) NOT NULL DEFAULT 'OPEN',
    "resolution_kind" VARCHAR(32),
    "resolution_notes" TEXT,
    "resolved_by" UUID,
    "resolved_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "recon_exception_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "denial_case" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID,
    "claim_id" TEXT NOT NULL,
    "payer_id" UUID NOT NULL,
    "denial_code" TEXT NOT NULL,
    "root_cause" VARCHAR(64) NOT NULL DEFAULT 'CODE',
    "evidence_template_id" VARCHAR(100),
    "amount_aed" DECIMAL(12,2) NOT NULL,
    "deadline_at" TIMESTAMP(3),
    "winnability" DECIMAL(5,2),
    "status" VARCHAR(32) NOT NULL DEFAULT 'DRAFT',
    "appeal_status_updated_at" TIMESTAMP(3),
    "appeal_draft" TEXT,
    "urgency_score" DECIMAL(5,2),
    "winnability_score" DECIMAL(5,2),
    "priority_rank" DECIMAL(5,2),
    "value_at_stake" DECIMAL(12,2),
    "eclaim_payload_id" UUID,
    "submitted_at" TIMESTAMP(3),
    "transaction_reference" TEXT,
    "outcome_status" VARCHAR(32),
    "outcome_amount" DECIMAL(12,2),
    "time_to_resolution" INTEGER,
    "impact_roi" DECIMAL(5,2),
    "decided_at" TIMESTAMP(3),
    "fwa_flag" BOOLEAN NOT NULL DEFAULT false,
    "hical_reference" TEXT,
    "hical_filed_at" TIMESTAMP(3),
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "denial_case_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appeal" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "denial_case_id" UUID NOT NULL,
    "status" VARCHAR(32) NOT NULL DEFAULT 'DRAFT',
    "drafted_by" VARCHAR(16) NOT NULL,
    "evidence" JSONB NOT NULL DEFAULT '[]',
    "regulatory_citation" TEXT,
    "urgency_score" DECIMAL(5,2),
    "value_score" DECIMAL(5,2),
    "winnability_score" DECIMAL(5,2),
    "priority_score" DECIMAL(5,2),
    "appeal_draft" TEXT,
    "eclaim_payload_id" UUID,
    "transaction_reference" TEXT,
    "submitted_at" TIMESTAMP(3),
    "outcome_status" VARCHAR(32),
    "outcome_at" TIMESTAMP(3),
    "recovered_aed" DECIMAL(12,2),
    "time_to_resolution" INTEGER,
    "impact_roi" DECIMAL(5,2),
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "appeal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "complaint_case" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID,
    "category" VARCHAR(64) NOT NULL,
    "detail" TEXT NOT NULL,
    "status" VARCHAR(64) NOT NULL DEFAULT 'LOGGED',
    "intake_source" VARCHAR(32) NOT NULL DEFAULT 'MANUAL',
    "deadline_at" TIMESTAMP(3),
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "complaint_case_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recovery_case" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID,
    "reason" VARCHAR(64) NOT NULL,
    "subrogation_target" VARCHAR(64),
    "status" VARCHAR(64) NOT NULL DEFAULT 'FLAGGED',
    "amount_aed" DECIMAL(12,2) NOT NULL,
    "fwa_flag" BOOLEAN NOT NULL DEFAULT false,
    "hical_required" BOOLEAN NOT NULL DEFAULT false,
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "recovery_case_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hical_report" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "recovery_case_id" UUID NOT NULL,
    "denial_case_id" UUID,
    "report_ref" TEXT NOT NULL,
    "submitted_to" TEXT NOT NULL DEFAULT 'DHIC',
    "law_reference" TEXT NOT NULL DEFAULT 'Law 11/2013',
    "filed_at" TIMESTAMP(3),
    "status" VARCHAR(32) NOT NULL DEFAULT 'DRAFT',
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "hical_report_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evidence_item" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "denial_case_id" UUID NOT NULL,
    "evidence_type" VARCHAR(32) NOT NULL,
    "source_type" VARCHAR(32) NOT NULL,
    "source_id" TEXT,
    "citation" TEXT,
    "relevance_score" DECIMAL(5,2),
    "extracted_at" TIMESTAMP(3),
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "evidence_item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "appeal_assignment" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "denial_case_id" UUID NOT NULL,
    "assigned_reviewer_id" UUID NOT NULL,
    "assignment_date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "assignment_reason" VARCHAR(100),
    "status" VARCHAR(32) NOT NULL DEFAULT 'ASSIGNED',
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "appeal_assignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "denial_case_history" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "denial_case_id" UUID NOT NULL,
    "event_type" VARCHAR(100) NOT NULL,
    "from_status" VARCHAR(50),
    "to_status" VARCHAR(50),
    "actor_id" UUID,
    "actor_name" TEXT,
    "action_timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reason" TEXT,
    "payload" JSONB,
    "previous_hash" BYTEA,
    "event_hash" BYTEA,
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "denial_case_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "hical_submission" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "denial_case_id" UUID NOT NULL,
    "submission_reference" TEXT NOT NULL,
    "submission_content" JSONB NOT NULL DEFAULT '{}',
    "submitted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" VARCHAR(32) NOT NULL DEFAULT 'FILED',
    "dhic_response" TEXT NOT NULL DEFAULT '',
    "response_received_at" TIMESTAMP(3),
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "hical_submission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_run" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID,
    "visit_id" UUID,
    "agent" VARCHAR(32) NOT NULL,
    "mode" VARCHAR(32) NOT NULL DEFAULT 'Shadow',
    "status" VARCHAR(32) NOT NULL DEFAULT 'Pending',
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "error_message" TEXT NOT NULL DEFAULT '',
    "execution_metadata" JSONB NOT NULL DEFAULT '{}',
    "model_provider" VARCHAR(64) NOT NULL DEFAULT 'mock',
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "agent_run_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "model_invocation_log" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "agent" VARCHAR(32) NOT NULL,
    "model" VARCHAR(32) NOT NULL,
    "prompt_version" TEXT NOT NULL,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "cached" BOOLEAN NOT NULL DEFAULT false,
    "latency_ms" INTEGER,
    "guardrail_action" TEXT,
    "tokenized" BOOLEAN NOT NULL DEFAULT true,
    "request_ref" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "model_invocation_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_decision" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID,
    "visit_id" UUID,
    "agent_run_id" UUID,
    "agent" VARCHAR(32) NOT NULL,
    "decision" TEXT NOT NULL,
    "explanation" TEXT NOT NULL,
    "rule_cited" TEXT,
    "readiness_score" INTEGER,
    "model_invocation_id" UUID,
    "inputs_ref" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_decision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ai_invocation" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "agent_run_id" UUID NOT NULL,
    "visit_id" UUID,
    "eligibility_check_id" UUID,
    "task" VARCHAR(128) NOT NULL,
    "provider" VARCHAR(64) NOT NULL,
    "model_identifier" VARCHAR(255) NOT NULL DEFAULT '',
    "prompt_version" VARCHAR(64) NOT NULL,
    "status" VARCHAR(32) NOT NULL DEFAULT 'STARTED',
    "started_at" TIMESTAMP(3) NOT NULL,
    "completed_at" TIMESTAMP(3),
    "latency_ms" INTEGER NOT NULL DEFAULT 0,
    "input_tokens" INTEGER NOT NULL DEFAULT 0,
    "output_tokens" INTEGER NOT NULL DEFAULT 0,
    "guardrail_status" VARCHAR(32) NOT NULL DEFAULT '',
    "error_category" VARCHAR(64) NOT NULL DEFAULT '',
    "request_id" VARCHAR(255) NOT NULL DEFAULT '',
    "correlation_id" VARCHAR(128) NOT NULL DEFAULT '',
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "ai_invocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shadow_comparison" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "human_decision" TEXT NOT NULL,
    "agent_decision" TEXT NOT NULL,
    "is_divergence" BOOLEAN NOT NULL,
    "resolved" BOOLEAN NOT NULL DEFAULT false,
    "detected_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shadow_comparison_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "divergence" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "shadow_comparison_id" UUID NOT NULL,
    "agent" TEXT NOT NULL,
    "payer" TEXT NOT NULL,
    "status" VARCHAR(32) NOT NULL DEFAULT 'OPEN',
    "detected_at" TIMESTAMP(3) NOT NULL,
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "divergence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "divergence_resolution" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "divergence_id" UUID NOT NULL,
    "category" TEXT NOT NULL,
    "notes" TEXT NOT NULL,
    "rules_engine_change" BOOLEAN NOT NULL DEFAULT false,
    "created_rule_id" UUID,
    "resolved_by" UUID NOT NULL,
    "resolved_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "divergence_resolution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "graduation_cell" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "agent_id" TEXT NOT NULL,
    "payer" TEXT NOT NULL,
    "mode" VARCHAR(32) NOT NULL DEFAULT 'SHADOW',
    "accuracy" DECIMAL(5,2) NOT NULL,
    "cases" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "graduation_cell_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "learning_event" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "date" TIMESTAMP(3) NOT NULL,
    "kind" VARCHAR(32) NOT NULL,
    "title" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "impact" TEXT,
    "href" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "learning_event_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rule" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "code" TEXT NOT NULL,
    "source" VARCHAR(32) NOT NULL DEFAULT 'Medexa',
    "payer" TEXT,
    "workflow_step" VARCHAR(32) NOT NULL,
    "scope" TEXT NOT NULL,
    "condition" TEXT NOT NULL DEFAULT '',
    "handling" TEXT NOT NULL,
    "provenance" TEXT NOT NULL,
    "status" VARCHAR(32) NOT NULL DEFAULT 'Active',
    "added_from" TEXT,
    "procedure_codes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "encounter_class" VARCHAR(32),
    "facility_id" UUID,
    "effective_from" DATE,
    "effective_to" DATE,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "rule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rule_version" (
    "id" UUID NOT NULL,
    "rule_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "ruleset_version" TEXT NOT NULL,
    "effective_date" DATE NOT NULL,
    "effective_to" DATE,
    "condition" TEXT NOT NULL DEFAULT '',
    "outcome" VARCHAR(32) NOT NULL,
    "reason_code" VARCHAR(64) NOT NULL DEFAULT '',
    "text" TEXT,
    "definition" JSONB,
    "published_by" VARCHAR(128) NOT NULL DEFAULT '',
    "published_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rule_version_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admission_rule" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "code" TEXT NOT NULL,
    "payer" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "condition" TEXT NOT NULL DEFAULT '',
    "handling" TEXT NOT NULL,
    "provenance" TEXT NOT NULL,
    "status" VARCHAR(32) NOT NULL DEFAULT 'Active',
    "added_from" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "admission_rule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "impact_metric" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "period" TEXT NOT NULL,
    "recovered_value_aed" DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    "denials_prevented" INTEGER NOT NULL DEFAULT 0,
    "fines_avoided_aed" DECIMAL(14,2) NOT NULL DEFAULT 0.00,
    "hours_saved" DECIMAL(12,1) NOT NULL DEFAULT 0.0,
    "computed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "impact_metric_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" VARCHAR(32) NOT NULL,
    "title" TEXT NOT NULL,
    "detail" TEXT NOT NULL,
    "href" TEXT,
    "unread" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dashboard_snapshot" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "metric_key" TEXT NOT NULL,
    "value" DECIMAL(20,6) NOT NULL,
    "period" TEXT NOT NULL,
    "computed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dashboard_snapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "blob_key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" VARCHAR(16) NOT NULL,
    "ext" TEXT NOT NULL,
    "size_bytes" BIGINT NOT NULL DEFAULT 0,
    "folder" TEXT,
    "added_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_access_log" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "document_id" UUID NOT NULL,
    "user_email" TEXT NOT NULL,
    "action" TEXT NOT NULL DEFAULT 'view',
    "ip" TEXT,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "document_access_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rag_embedding" (
    "id" UUID NOT NULL,
    "tenant_id" UUID,
    "source_type" VARCHAR(32) NOT NULL,
    "source_id" TEXT NOT NULL,
    "chunk_text" TEXT NOT NULL,
    "embedding" vector(1024),
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rag_embedding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "token_vault" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "token" TEXT NOT NULL,
    "value_enc" BYTEA NOT NULL,
    "entity_type" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3),

    CONSTRAINT "token_vault_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "integration_connections" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "kind" VARCHAR(64) NOT NULL,
    "label" VARCHAR(255) NOT NULL DEFAULT '',
    "status" VARCHAR(32) NOT NULL DEFAULT 'inactive',
    "endpoint_url" TEXT NOT NULL DEFAULT '',
    "config" JSONB NOT NULL DEFAULT '{}',
    "last_ok_at" TIMESTAMP(3),
    "last_error" TEXT NOT NULL DEFAULT '',
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "integration_connections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "edch_correlation" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "correlation_id" TEXT NOT NULL,
    "purpose" VARCHAR(32) NOT NULL DEFAULT 'Eligibility.Enquiry',
    "status" VARCHAR(32) NOT NULL DEFAULT 'Queued',
    "sender_id" TEXT NOT NULL,
    "receiver_id" TEXT NOT NULL,
    "payer_id" TEXT NOT NULL,
    "via_tpa" BOOLEAN NOT NULL DEFAULT false,
    "service_date" DATE,
    "procedure_code" TEXT,
    "procedure_description" TEXT,
    "payload" JSONB NOT NULL DEFAULT '{}',
    "eligibility_check_id" UUID,
    "visit_id" UUID,
    "case_id" UUID,
    "dispatched_at" TIMESTAMP(3),
    "failure_reason" TEXT,
    "ack_transaction_id" TEXT,
    "transport_operation" TEXT,
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "edch_correlation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "edch_inbound_message" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "message_id" TEXT NOT NULL,
    "payload_sha256" VARCHAR(64) NOT NULL,
    "source" VARCHAR(16) NOT NULL,
    "purpose" VARCHAR(64) NOT NULL DEFAULT '',
    "sender_id" TEXT NOT NULL DEFAULT '',
    "edch_correlation_id" UUID,
    "matched_correlation_id" TEXT,
    "byte_length" INTEGER NOT NULL DEFAULT 0,
    "body" TEXT NOT NULL,
    "duplicate_of_id" UUID,
    "downloaded_at" TIMESTAMP(3),
    "processed_at" TIMESTAMP(3),
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "edch_inbound_message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "canonical_quarantine" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "resource_type" TEXT NOT NULL,
    "issues" JSONB NOT NULL DEFAULT '[]',
    "payload" JSONB NOT NULL DEFAULT '{}',
    "profile_version" TEXT NOT NULL,
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "canonical_quarantine_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tenant_slug_key" ON "tenant"("slug");

-- CreateIndex
CREATE INDEX "outbox_event_tenant_id_published_created_at_idx" ON "outbox_event"("tenant_id", "published", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "payer_payer_code_key" ON "payer"("payer_code");

-- CreateIndex
CREATE UNIQUE INDEX "tpa_tpa_code_key" ON "tpa"("tpa_code");

-- CreateIndex
CREATE INDEX "coverage_tenant_id_idx" ON "coverage"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "coverage_tenant_id_payer_id_member_id_hash_key" ON "coverage"("tenant_id", "payer_id", "member_id_hash");

-- CreateIndex
CREATE INDEX "visit_tenant_id_idx" ON "visit"("tenant_id");

-- CreateIndex
CREATE INDEX "visit_tenant_id_patient_id_checked_in_at_idx" ON "visit"("tenant_id", "patient_id", "checked_in_at");

-- CreateIndex
CREATE INDEX "visit_tenant_id_emirates_id_hash_idx" ON "visit"("tenant_id", "emirates_id_hash");

-- CreateIndex
CREATE INDEX "visit_tenant_id_eligibility_state_registered_on_idx" ON "visit"("tenant_id", "eligibility_state", "registered_on");

-- CreateIndex
CREATE INDEX "visit_tenant_pat_dept_day" ON "visit"("tenant_id", "patient_id", "department_key", "registered_on");

-- CreateIndex
CREATE INDEX "patient_tenant_id_mrn_idx" ON "patient"("tenant_id", "mrn");

-- CreateIndex
CREATE UNIQUE INDEX "patient_tenant_id_emirates_id_hash_key" ON "patient"("tenant_id", "emirates_id_hash");

-- CreateIndex
CREATE INDEX "encounter_tenant_id_idx" ON "encounter"("tenant_id");

-- CreateIndex
CREATE INDEX "encounter_tenant_id_patient_id_idx" ON "encounter"("tenant_id", "patient_id");

-- CreateIndex
CREATE INDEX "encounter_tenant_id_start_at_idx" ON "encounter"("tenant_id", "start_at");

-- CreateIndex
CREATE INDEX "encounter_tenant_id_encounter_type_idx" ON "encounter"("tenant_id", "encounter_type");

-- CreateIndex
CREATE INDEX "encounter_case_id_idx" ON "encounter"("case_id");

-- CreateIndex
CREATE INDEX "encounter_coverage_id_idx" ON "encounter"("coverage_id");

-- CreateIndex
CREATE INDEX "documentation_query_tenant_id_case_id_status_idx" ON "documentation_query"("tenant_id", "case_id", "status");

-- CreateIndex
CREATE INDEX "case_tenant_id_submission_status_idx" ON "case"("tenant_id", "submission_status");

-- CreateIndex
CREATE INDEX "case_tenant_id_status_idx" ON "case"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "case_tenant_id_patient_id_idx" ON "case"("tenant_id", "patient_id");

-- CreateIndex
CREATE INDEX "case_tenant_id_workflow_step_review_status_idx" ON "case"("tenant_id", "workflow_step", "review_status");

-- CreateIndex
CREATE INDEX "case_tenant_id_near_breach_idx" ON "case"("tenant_id", "near_breach");

-- CreateIndex
CREATE UNIQUE INDEX "uniq_case_tenant_case_ref" ON "case"("tenant_id", "case_ref");

-- CreateIndex
CREATE INDEX "diagnosis_tenant_id_case_id_idx" ON "diagnosis"("tenant_id", "case_id");

-- CreateIndex
CREATE INDEX "diagnosis_tenant_id_encounter_id_idx" ON "diagnosis"("tenant_id", "encounter_id");

-- CreateIndex
CREATE INDEX "diagnosis_tenant_id_code_idx" ON "diagnosis"("tenant_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "uniq_diagnosis_case_ordinal" ON "diagnosis"("case_id", "ordinal");

-- CreateIndex
CREATE UNIQUE INDEX "uniq_diagnosis_encounter_ordinal" ON "diagnosis"("encounter_id", "ordinal");

-- CreateIndex
CREATE INDEX "service_line_tenant_id_case_id_idx" ON "service_line"("tenant_id", "case_id");

-- CreateIndex
CREATE INDEX "service_line_tenant_id_encounter_id_idx" ON "service_line"("tenant_id", "encounter_id");

-- CreateIndex
CREATE INDEX "service_line_code_idx" ON "service_line"("code");

-- CreateIndex
CREATE UNIQUE INDEX "service_line_case_id_activity_id_key" ON "service_line"("case_id", "activity_id");

-- CreateIndex
CREATE INDEX "activity_observation_tenant_id_service_line_id_idx" ON "activity_observation"("tenant_id", "service_line_id");

-- CreateIndex
CREATE INDEX "activity_observation_referral_id_idx" ON "activity_observation"("referral_id");

-- CreateIndex
CREATE INDEX "supporting_document_tenant_id_encounter_id_idx" ON "supporting_document"("tenant_id", "encounter_id");

-- CreateIndex
CREATE INDEX "supporting_document_tenant_id_case_id_idx" ON "supporting_document"("tenant_id", "case_id");

-- CreateIndex
CREATE INDEX "supporting_document_tenant_id_scan_status_idx" ON "supporting_document"("tenant_id", "scan_status");

-- CreateIndex
CREATE INDEX "supporting_document_service_line_id_idx" ON "supporting_document"("service_line_id");

-- CreateIndex
CREATE INDEX "audit_event_tenant_id_case_id_idx" ON "audit_event"("tenant_id", "case_id");

-- CreateIndex
CREATE INDEX "audit_event_tenant_id_action_idx" ON "audit_event"("tenant_id", "action");

-- CreateIndex
CREATE INDEX "audit_event_tenant_id_sequence_idx" ON "audit_event"("tenant_id", "sequence");

-- CreateIndex
CREATE INDEX "audit_event_tenant_id_occurred_at_idx" ON "audit_event"("tenant_id", "occurred_at");

-- CreateIndex
CREATE INDEX "audit_event_case_id_idx" ON "audit_event"("case_id");

-- CreateIndex
CREATE UNIQUE INDEX "audit_event_tenant_id_sequence_key" ON "audit_event"("tenant_id", "sequence");

-- CreateIndex
CREATE INDEX "provenance_tenant_id_resource_type_resource_id_idx" ON "provenance"("tenant_id", "resource_type", "resource_id");

-- CreateIndex
CREATE INDEX "provenance_model_invocation_id_idx" ON "provenance"("model_invocation_id");

-- CreateIndex
CREATE INDEX "claim_submission_tenant_id_case_id_idx" ON "claim_submission"("tenant_id", "case_id");

-- CreateIndex
CREATE INDEX "claim_submission_tenant_id_status_idx" ON "claim_submission"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "claim_submission_payer_id_idx" ON "claim_submission"("payer_id");

-- CreateIndex
CREATE UNIQUE INDEX "uniq_claim_submission_tenant_claim_id" ON "claim_submission"("tenant_id", "claim_id");

-- CreateIndex
CREATE INDEX "eclaim_payload_tenant_id_claim_submission_id_idx" ON "eclaim_payload"("tenant_id", "claim_submission_id");

-- CreateIndex
CREATE INDEX "scrub_finding_tenant_id_claim_submission_id_idx" ON "scrub_finding"("tenant_id", "claim_submission_id");

-- CreateIndex
CREATE INDEX "scrub_finding_brvr_rule_id_idx" ON "scrub_finding"("brvr_rule_id");

-- CreateIndex
CREATE INDEX "resubmission_tenant_id_case_id_idx" ON "resubmission"("tenant_id", "case_id");

-- CreateIndex
CREATE INDEX "resubmission_tenant_id_claim_submission_id_idx" ON "resubmission"("tenant_id", "claim_submission_id");

-- CreateIndex
CREATE INDEX "resubmission_tenant_id_status_idx" ON "resubmission"("tenant_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "brvr_rule_ecl_vr_id_key" ON "brvr_rule"("ecl_vr_id");

-- CreateIndex
CREATE INDEX "brvr_rule_object_element_idx" ON "brvr_rule"("object", "element");

-- CreateIndex
CREATE UNIQUE INDEX "facility_tenant_id_code_key" ON "facility"("tenant_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "app_user_cognito_sub_key" ON "app_user"("cognito_sub");

-- CreateIndex
CREATE UNIQUE INDEX "app_user_tenant_id_email_key" ON "app_user"("tenant_id", "email");

-- CreateIndex
CREATE UNIQUE INDEX "role_key_key" ON "role"("key");

-- CreateIndex
CREATE UNIQUE INDEX "user_role_tenant_id_user_id_role_id_key" ON "user_role"("tenant_id", "user_id", "role_id");

-- CreateIndex
CREATE UNIQUE INDEX "session_token_jti_key" ON "session"("token_jti");

-- CreateIndex
CREATE INDEX "login_audit_tenant_id_occurred_at_idx" ON "login_audit"("tenant_id", "occurred_at");

-- CreateIndex
CREATE INDEX "login_audit_email_attempted_idx" ON "login_audit"("email_attempted");

-- CreateIndex
CREATE INDEX "idempotency_record_expires_at_idx" ON "idempotency_record"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_record_tenant_id_key_key" ON "idempotency_record"("tenant_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "async_operation_operation_ref_key" ON "async_operation"("operation_ref");

-- CreateIndex
CREATE INDEX "async_operation_tenant_id_status_idx" ON "async_operation"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "denial_code_root_cause_family_idx" ON "denial_code"("root_cause_family");

-- CreateIndex
CREATE UNIQUE INDEX "regulatory_rule_key_key" ON "regulatory_rule"("key");

-- CreateIndex
CREATE INDEX "regulatory_rule_category_idx" ON "regulatory_rule"("category");

-- CreateIndex
CREATE UNIQUE INDEX "resolution_category_key_key" ON "resolution_category"("key");

-- CreateIndex
CREATE UNIQUE INDEX "drg_pricing_irdrg_code_key" ON "drg_pricing"("irdrg_code");

-- CreateIndex
CREATE UNIQUE INDEX "payer_playbook_tenant_id_payer_id_key" ON "payer_playbook"("tenant_id", "payer_id");

-- CreateIndex
CREATE UNIQUE INDEX "payer_stats_tenant_id_payer_id_period_key" ON "payer_stats"("tenant_id", "payer_id", "period");

-- CreateIndex
CREATE INDEX "scribe_session_tenant_id_encounter_id_idx" ON "scribe_session"("tenant_id", "encounter_id");

-- CreateIndex
CREATE INDEX "scribe_session_tenant_id_status_idx" ON "scribe_session"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "scribe_session_patient_id_idx" ON "scribe_session"("patient_id");

-- CreateIndex
CREATE INDEX "consultation_note_scribe_session_id_idx" ON "consultation_note"("scribe_session_id");

-- CreateIndex
CREATE UNIQUE INDEX "note_section_note_id_section_key" ON "note_section"("note_id", "section");

-- CreateIndex
CREATE INDEX "service_order_tenant_id_visit_id_idx" ON "service_order"("tenant_id", "visit_id");

-- CreateIndex
CREATE INDEX "service_order_tenant_id_release_state_idx" ON "service_order"("tenant_id", "release_state");

-- CreateIndex
CREATE UNIQUE INDEX "eligibility_check_agent_run_id_key" ON "eligibility_check"("agent_run_id");

-- CreateIndex
CREATE INDEX "eligibility_check_tenant_id_case_id_idx" ON "eligibility_check"("tenant_id", "case_id");

-- CreateIndex
CREATE INDEX "eligibility_check_status_idx" ON "eligibility_check"("status");

-- CreateIndex
CREATE INDEX "eligibility_check_visit_id_is_current_created_at_idx" ON "eligibility_check"("visit_id", "is_current", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "eligibility_check_visit_id_idempotency_key_key" ON "eligibility_check"("visit_id", "idempotency_key");

-- CreateIndex
CREATE INDEX "eligibility_check_item_tenant_id_idx" ON "eligibility_check_item"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "eligibility_check_item_eligibility_check_id_check_type_key" ON "eligibility_check_item"("eligibility_check_id", "check_type");

-- CreateIndex
CREATE INDEX "eligibility_benefit_tenant_id_eligibility_check_id_idx" ON "eligibility_benefit"("tenant_id", "eligibility_check_id");

-- CreateIndex
CREATE UNIQUE INDEX "eligibility_routing_intent_eligibility_check_id_key" ON "eligibility_routing_intent"("eligibility_check_id");

-- CreateIndex
CREATE UNIQUE INDEX "eligibility_bypass_bypass_check_id_key" ON "eligibility_bypass"("bypass_check_id");

-- CreateIndex
CREATE INDEX "eligibility_review_tenant_id_status_priority_idx" ON "eligibility_review"("tenant_id", "status", "priority");

-- CreateIndex
CREATE INDEX "authorization_request_tenant_id_review_status_idx" ON "authorization_request"("tenant_id", "review_status");

-- CreateIndex
CREATE INDEX "rule_layer_result_authorization_request_id_layer_idx" ON "rule_layer_result"("authorization_request_id", "layer");

-- CreateIndex
CREATE UNIQUE INDEX "rule_layer_result_authorization_request_id_layer_source_reg_key" ON "rule_layer_result"("authorization_request_id", "layer", "source_register", "rule_key");

-- CreateIndex
CREATE INDEX "document_requirement_tenant_id_authorization_request_id_idx" ON "document_requirement"("tenant_id", "authorization_request_id");

-- CreateIndex
CREATE INDEX "preauth_review_tenant_id_authorization_request_id_idx" ON "preauth_review"("tenant_id", "authorization_request_id");

-- CreateIndex
CREATE INDEX "prior_auth_policy_service_code_idx" ON "prior_auth_policy"("service_code");

-- CreateIndex
CREATE UNIQUE INDEX "prior_auth_policy_payer_service_code_key" ON "prior_auth_policy"("payer", "service_code");

-- CreateIndex
CREATE INDEX "case_status_history_tenant_id_case_id_changed_at_idx" ON "case_status_history"("tenant_id", "case_id", "changed_at");

-- CreateIndex
CREATE INDEX "referral_tenant_id_patient_id_idx" ON "referral"("tenant_id", "patient_id");

-- CreateIndex
CREATE INDEX "stay_tenant_id_status_idx" ON "stay"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "stay_tenant_id_patient_id_idx" ON "stay"("tenant_id", "patient_id");

-- CreateIndex
CREATE INDEX "stay_payer_idx" ON "stay"("payer");

-- CreateIndex
CREATE UNIQUE INDEX "admission_info_stay_id_key" ON "admission_info"("stay_id");

-- CreateIndex
CREATE UNIQUE INDEX "concurrent_review_stay_id_sequence_key" ON "concurrent_review"("stay_id", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "discharge_summary_stay_id_key" ON "discharge_summary"("stay_id");

-- CreateIndex
CREATE UNIQUE INDEX "stay_coverage_stay_id_key" ON "stay_coverage"("stay_id");

-- CreateIndex
CREATE INDEX "remittance_tenant_id_claim_submission_id_idx" ON "remittance"("tenant_id", "claim_submission_id");

-- CreateIndex
CREATE INDEX "remittance_payment_reference_idx" ON "remittance"("payment_reference");

-- CreateIndex
CREATE INDEX "remittance_tenant_id_parse_status_idx" ON "remittance"("tenant_id", "parse_status");

-- CreateIndex
CREATE INDEX "remittance_tenant_id_transaction_reference_idx" ON "remittance"("tenant_id", "transaction_reference");

-- CreateIndex
CREATE UNIQUE INDEX "remittance_tenant_id_payment_reference_claim_submission_id_key" ON "remittance"("tenant_id", "payment_reference", "claim_submission_id");

-- CreateIndex
CREATE INDEX "remit_line_tenant_id_remittance_id_idx" ON "remit_line"("tenant_id", "remittance_id");

-- CreateIndex
CREATE INDEX "remit_line_denial_code_idx" ON "remit_line"("denial_code");

-- CreateIndex
CREATE INDEX "remit_line_service_line_id_idx" ON "remit_line"("service_line_id");

-- CreateIndex
CREATE INDEX "reconciliation_tenant_id_case_id_idx" ON "reconciliation"("tenant_id", "case_id");

-- CreateIndex
CREATE INDEX "reconciliation_tenant_id_claim_id_idx" ON "reconciliation"("tenant_id", "claim_id");

-- CreateIndex
CREATE INDEX "reconciliation_tenant_id_status_idx" ON "reconciliation"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "reconciliation_payer_id_idx" ON "reconciliation"("payer_id");

-- CreateIndex
CREATE INDEX "reconciliation_tenant_id_investigation_status_idx" ON "reconciliation"("tenant_id", "investigation_status");

-- CreateIndex
CREATE INDEX "variance_tenant_id_reconciliation_id_idx" ON "variance"("tenant_id", "reconciliation_id");

-- CreateIndex
CREATE INDEX "variance_denial_code_idx" ON "variance"("denial_code");

-- CreateIndex
CREATE INDEX "variance_appeal_id_idx" ON "variance"("appeal_id");

-- CreateIndex
CREATE INDEX "variance_tenant_id_status_due_at_idx" ON "variance"("tenant_id", "status", "due_at");

-- CreateIndex
CREATE INDEX "recon_exception_tenant_id_reconciliation_id_idx" ON "recon_exception"("tenant_id", "reconciliation_id");

-- CreateIndex
CREATE INDEX "recon_exception_tenant_id_status_idx" ON "recon_exception"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "denial_case_tenant_id_claim_id_idx" ON "denial_case"("tenant_id", "claim_id");

-- CreateIndex
CREATE INDEX "denial_case_tenant_id_status_idx" ON "denial_case"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "denial_case_payer_id_idx" ON "denial_case"("payer_id");

-- CreateIndex
CREATE INDEX "denial_case_denial_code_idx" ON "denial_case"("denial_code");

-- CreateIndex
CREATE INDEX "appeal_tenant_id_denial_case_id_idx" ON "appeal"("tenant_id", "denial_case_id");

-- CreateIndex
CREATE INDEX "appeal_tenant_id_status_idx" ON "appeal"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "appeal_tenant_id_priority_score_idx" ON "appeal"("tenant_id", "priority_score");

-- CreateIndex
CREATE INDEX "complaint_case_tenant_id_status_idx" ON "complaint_case"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "complaint_case_tenant_id_category_idx" ON "complaint_case"("tenant_id", "category");

-- CreateIndex
CREATE INDEX "complaint_case_case_id_idx" ON "complaint_case"("case_id");

-- CreateIndex
CREATE INDEX "recovery_case_tenant_id_status_idx" ON "recovery_case"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "recovery_case_tenant_id_reason_idx" ON "recovery_case"("tenant_id", "reason");

-- CreateIndex
CREATE INDEX "recovery_case_case_id_idx" ON "recovery_case"("case_id");

-- CreateIndex
CREATE INDEX "hical_report_tenant_id_recovery_case_id_idx" ON "hical_report"("tenant_id", "recovery_case_id");

-- CreateIndex
CREATE INDEX "hical_report_denial_case_id_idx" ON "hical_report"("denial_case_id");

-- CreateIndex
CREATE UNIQUE INDEX "hical_report_tenant_id_report_ref_key" ON "hical_report"("tenant_id", "report_ref");

-- CreateIndex
CREATE INDEX "evidence_item_tenant_id_denial_case_id_idx" ON "evidence_item"("tenant_id", "denial_case_id");

-- CreateIndex
CREATE INDEX "appeal_assignment_tenant_id_assigned_reviewer_id_idx" ON "appeal_assignment"("tenant_id", "assigned_reviewer_id");

-- CreateIndex
CREATE INDEX "appeal_assignment_tenant_id_denial_case_id_idx" ON "appeal_assignment"("tenant_id", "denial_case_id");

-- CreateIndex
CREATE INDEX "denial_case_history_tenant_id_denial_case_id_action_timesta_idx" ON "denial_case_history"("tenant_id", "denial_case_id", "action_timestamp");

-- CreateIndex
CREATE UNIQUE INDEX "hical_submission_submission_reference_key" ON "hical_submission"("submission_reference");

-- CreateIndex
CREATE INDEX "hical_submission_tenant_id_denial_case_id_idx" ON "hical_submission"("tenant_id", "denial_case_id");

-- CreateIndex
CREATE INDEX "hical_submission_status_idx" ON "hical_submission"("status");

-- CreateIndex
CREATE INDEX "agent_run_tenant_id_agent_status_idx" ON "agent_run"("tenant_id", "agent", "status");

-- CreateIndex
CREATE INDEX "model_invocation_log_tenant_id_created_at_idx" ON "model_invocation_log"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "model_invocation_log_tenant_id_agent_model_idx" ON "model_invocation_log"("tenant_id", "agent", "model");

-- CreateIndex
CREATE UNIQUE INDEX "agent_decision_agent_run_id_key" ON "agent_decision"("agent_run_id");

-- CreateIndex
CREATE INDEX "agent_decision_tenant_id_case_id_idx" ON "agent_decision"("tenant_id", "case_id");

-- CreateIndex
CREATE INDEX "agent_decision_model_invocation_id_idx" ON "agent_decision"("model_invocation_id");

-- CreateIndex
CREATE INDEX "ai_invocation_tenant_id_task_started_at_idx" ON "ai_invocation"("tenant_id", "task", "started_at");

-- CreateIndex
CREATE INDEX "shadow_comparison_tenant_id_case_id_idx" ON "shadow_comparison"("tenant_id", "case_id");

-- CreateIndex
CREATE INDEX "shadow_comparison_tenant_id_is_divergence_resolved_idx" ON "shadow_comparison"("tenant_id", "is_divergence", "resolved");

-- CreateIndex
CREATE INDEX "divergence_tenant_id_status_idx" ON "divergence"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "divergence_shadow_comparison_id_idx" ON "divergence"("shadow_comparison_id");

-- CreateIndex
CREATE INDEX "divergence_agent_payer_idx" ON "divergence"("agent", "payer");

-- CreateIndex
CREATE UNIQUE INDEX "divergence_resolution_divergence_id_key" ON "divergence_resolution"("divergence_id");

-- CreateIndex
CREATE INDEX "divergence_resolution_tenant_id_category_idx" ON "divergence_resolution"("tenant_id", "category");

-- CreateIndex
CREATE INDEX "graduation_cell_tenant_id_mode_idx" ON "graduation_cell"("tenant_id", "mode");

-- CreateIndex
CREATE UNIQUE INDEX "graduation_cell_tenant_id_agent_id_payer_key" ON "graduation_cell"("tenant_id", "agent_id", "payer");

-- CreateIndex
CREATE INDEX "learning_event_tenant_id_date_idx" ON "learning_event"("tenant_id", "date");

-- CreateIndex
CREATE INDEX "rule_payer_workflow_step_idx" ON "rule"("payer", "workflow_step");

-- CreateIndex
CREATE INDEX "rule_status_idx" ON "rule"("status");

-- CreateIndex
CREATE INDEX "rule_workflow_step_status_idx" ON "rule"("workflow_step", "status");

-- CreateIndex
CREATE UNIQUE INDEX "rule_tenant_id_code_key" ON "rule"("tenant_id", "code");

-- CreateIndex
CREATE INDEX "rule_version_rule_id_effective_date_idx" ON "rule_version"("rule_id", "effective_date");

-- CreateIndex
CREATE UNIQUE INDEX "rule_version_rule_id_version_key" ON "rule_version"("rule_id", "version");

-- CreateIndex
CREATE INDEX "admission_rule_payer_idx" ON "admission_rule"("payer");

-- CreateIndex
CREATE UNIQUE INDEX "admission_rule_tenant_id_code_key" ON "admission_rule"("tenant_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "impact_metric_tenant_id_period_key" ON "impact_metric"("tenant_id", "period");

-- CreateIndex
CREATE INDEX "notification_tenant_id_user_id_unread_idx" ON "notification"("tenant_id", "user_id", "unread");

-- CreateIndex
CREATE INDEX "notification_tenant_id_created_at_idx" ON "notification"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "dashboard_snapshot_tenant_id_metric_key_idx" ON "dashboard_snapshot"("tenant_id", "metric_key");

-- CreateIndex
CREATE UNIQUE INDEX "dashboard_snapshot_tenant_id_metric_key_period_key" ON "dashboard_snapshot"("tenant_id", "metric_key", "period");

-- CreateIndex
CREATE INDEX "document_tenant_id_folder_idx" ON "document"("tenant_id", "folder");

-- CreateIndex
CREATE UNIQUE INDEX "document_tenant_id_blob_key_key" ON "document"("tenant_id", "blob_key");

-- CreateIndex
CREATE INDEX "document_access_log_tenant_id_document_id_occurred_at_idx" ON "document_access_log"("tenant_id", "document_id", "occurred_at");

-- CreateIndex
CREATE INDEX "document_access_log_user_email_idx" ON "document_access_log"("user_email");

-- CreateIndex
CREATE INDEX "rag_embedding_tenant_id_source_type_idx" ON "rag_embedding"("tenant_id", "source_type");

-- CreateIndex
CREATE INDEX "token_vault_tenant_id_expires_at_idx" ON "token_vault"("tenant_id", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "token_vault_tenant_id_token_key" ON "token_vault"("tenant_id", "token");

-- CreateIndex
CREATE INDEX "edch_correlation_tenant_id_status_idx" ON "edch_correlation"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "edch_correlation_tenant_id_eligibility_check_id_idx" ON "edch_correlation"("tenant_id", "eligibility_check_id");

-- CreateIndex
CREATE INDEX "edch_correlation_tenant_id_purpose_status_idx" ON "edch_correlation"("tenant_id", "purpose", "status");

-- CreateIndex
CREATE UNIQUE INDEX "edch_correlation_tenant_id_correlation_id_key" ON "edch_correlation"("tenant_id", "correlation_id");

-- CreateIndex
CREATE INDEX "edch_inbound_message_tenant_id_payload_sha256_idx" ON "edch_inbound_message"("tenant_id", "payload_sha256");

-- CreateIndex
CREATE INDEX "edch_inbound_message_tenant_id_matched_correlation_id_idx" ON "edch_inbound_message"("tenant_id", "matched_correlation_id");

-- CreateIndex
CREATE INDEX "edch_inbound_message_tenant_id_source_idx" ON "edch_inbound_message"("tenant_id", "source");

-- CreateIndex
CREATE UNIQUE INDEX "edch_inbound_message_tenant_id_message_id_key" ON "edch_inbound_message"("tenant_id", "message_id");

-- CreateIndex
CREATE INDEX "canonical_quarantine_tenant_id_resource_type_created_at_idx" ON "canonical_quarantine"("tenant_id", "resource_type", "created_at");

-- AddForeignKey
ALTER TABLE "outbox_event" ADD CONSTRAINT "outbox_event_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coverage" ADD CONSTRAINT "coverage_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coverage" ADD CONSTRAINT "coverage_payer_id_fkey" FOREIGN KEY ("payer_id") REFERENCES "payer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coverage" ADD CONSTRAINT "coverage_tpa_id_fkey" FOREIGN KEY ("tpa_id") REFERENCES "tpa"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coverage" ADD CONSTRAINT "coverage_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coverage" ADD CONSTRAINT "coverage_package_name_fkey" FOREIGN KEY ("package_name") REFERENCES "ref_benefit_package"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit" ADD CONSTRAINT "visit_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit" ADD CONSTRAINT "visit_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit" ADD CONSTRAINT "visit_coverage_id_fkey" FOREIGN KEY ("coverage_id") REFERENCES "coverage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "visit" ADD CONSTRAINT "visit_checked_in_by_fkey" FOREIGN KEY ("checked_in_by") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "patient" ADD CONSTRAINT "patient_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "encounter" ADD CONSTRAINT "encounter_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "encounter" ADD CONSTRAINT "encounter_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "encounter" ADD CONSTRAINT "encounter_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "encounter" ADD CONSTRAINT "encounter_coverage_id_fkey" FOREIGN KEY ("coverage_id") REFERENCES "coverage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "encounter" ADD CONSTRAINT "encounter_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documentation_query" ADD CONSTRAINT "documentation_query_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documentation_query" ADD CONSTRAINT "documentation_query_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documentation_query" ADD CONSTRAINT "documentation_query_note_id_fkey" FOREIGN KEY ("note_id") REFERENCES "consultation_note"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documentation_query" ADD CONSTRAINT "documentation_query_raised_by_fkey" FOREIGN KEY ("raised_by") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "documentation_query" ADD CONSTRAINT "documentation_query_response_note_id_fkey" FOREIGN KEY ("response_note_id") REFERENCES "consultation_note"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "case" ADD CONSTRAINT "case_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "case" ADD CONSTRAINT "case_payer_id_fkey" FOREIGN KEY ("payer_id") REFERENCES "payer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "case" ADD CONSTRAINT "case_coverage_id_fkey" FOREIGN KEY ("coverage_id") REFERENCES "coverage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "case" ADD CONSTRAINT "case_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "case" ADD CONSTRAINT "case_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "case" ADD CONSTRAINT "case_encounter_id_fkey" FOREIGN KEY ("encounter_id") REFERENCES "encounter"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "case" ADD CONSTRAINT "case_consultation_note_id_fkey" FOREIGN KEY ("consultation_note_id") REFERENCES "consultation_note"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "case" ADD CONSTRAINT "case_rule_cited_fkey" FOREIGN KEY ("rule_cited") REFERENCES "rule"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "diagnosis" ADD CONSTRAINT "diagnosis_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "diagnosis" ADD CONSTRAINT "diagnosis_encounter_id_fkey" FOREIGN KEY ("encounter_id") REFERENCES "encounter"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "diagnosis" ADD CONSTRAINT "diagnosis_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "diagnosis" ADD CONSTRAINT "diagnosis_code_fkey" FOREIGN KEY ("code") REFERENCES "dict_icd10cm"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_line" ADD CONSTRAINT "service_line_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_line" ADD CONSTRAINT "service_line_encounter_id_fkey" FOREIGN KEY ("encounter_id") REFERENCES "encounter"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_line" ADD CONSTRAINT "service_line_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_line" ADD CONSTRAINT "service_line_code_fkey" FOREIGN KEY ("code") REFERENCES "dict_cpt"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_observation" ADD CONSTRAINT "activity_observation_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_observation" ADD CONSTRAINT "activity_observation_service_line_id_fkey" FOREIGN KEY ("service_line_id") REFERENCES "service_line"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_observation" ADD CONSTRAINT "activity_observation_referral_id_fkey" FOREIGN KEY ("referral_id") REFERENCES "referral"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_observation" ADD CONSTRAINT "activity_observation_code_fkey" FOREIGN KEY ("code") REFERENCES "ref_observation_code"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supporting_document" ADD CONSTRAINT "supporting_document_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supporting_document" ADD CONSTRAINT "supporting_document_encounter_id_fkey" FOREIGN KEY ("encounter_id") REFERENCES "encounter"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supporting_document" ADD CONSTRAINT "supporting_document_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supporting_document" ADD CONSTRAINT "supporting_document_service_line_id_fkey" FOREIGN KEY ("service_line_id") REFERENCES "service_line"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_event" ADD CONSTRAINT "audit_event_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_event" ADD CONSTRAINT "audit_event_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_event" ADD CONSTRAINT "audit_event_reason_category_fkey" FOREIGN KEY ("reason_category") REFERENCES "resolution_category"("key") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provenance" ADD CONSTRAINT "provenance_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "provenance" ADD CONSTRAINT "provenance_model_invocation_id_fkey" FOREIGN KEY ("model_invocation_id") REFERENCES "model_invocation_log"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_submission" ADD CONSTRAINT "claim_submission_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_submission" ADD CONSTRAINT "claim_submission_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_submission" ADD CONSTRAINT "claim_submission_payer_id_fkey" FOREIGN KEY ("payer_id") REFERENCES "payer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_submission" ADD CONSTRAINT "claim_submission_tpa_id_fkey" FOREIGN KEY ("tpa_id") REFERENCES "tpa"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eclaim_payload" ADD CONSTRAINT "eclaim_payload_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eclaim_payload" ADD CONSTRAINT "eclaim_payload_claim_submission_id_fkey" FOREIGN KEY ("claim_submission_id") REFERENCES "claim_submission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scrub_finding" ADD CONSTRAINT "scrub_finding_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scrub_finding" ADD CONSTRAINT "scrub_finding_claim_submission_id_fkey" FOREIGN KEY ("claim_submission_id") REFERENCES "claim_submission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scrub_finding" ADD CONSTRAINT "scrub_finding_brvr_rule_id_fkey" FOREIGN KEY ("brvr_rule_id") REFERENCES "brvr_rule"("ecl_vr_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resubmission" ADD CONSTRAINT "resubmission_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resubmission" ADD CONSTRAINT "resubmission_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "resubmission" ADD CONSTRAINT "resubmission_claim_submission_id_fkey" FOREIGN KEY ("claim_submission_id") REFERENCES "claim_submission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "facility" ADD CONSTRAINT "facility_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "app_user" ADD CONSTRAINT "app_user_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_role" ADD CONSTRAINT "user_role_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_role" ADD CONSTRAINT "user_role_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_role" ADD CONSTRAINT "user_role_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "role"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_role" ADD CONSTRAINT "user_role_assigned_by_fkey" FOREIGN KEY ("assigned_by") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "session" ADD CONSTRAINT "session_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "login_audit" ADD CONSTRAINT "login_audit_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "login_audit" ADD CONSTRAINT "login_audit_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idempotency_record" ADD CONSTRAINT "idempotency_record_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "async_operation" ADD CONSTRAINT "async_operation_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payer_playbook" ADD CONSTRAINT "payer_playbook_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payer_playbook" ADD CONSTRAINT "payer_playbook_payer_id_fkey" FOREIGN KEY ("payer_id") REFERENCES "payer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payer_insight" ADD CONSTRAINT "payer_insight_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payer_insight" ADD CONSTRAINT "payer_insight_payer_id_fkey" FOREIGN KEY ("payer_id") REFERENCES "payer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payer_insight" ADD CONSTRAINT "payer_insight_playbook_id_fkey" FOREIGN KEY ("playbook_id") REFERENCES "payer_playbook"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payer_stats" ADD CONSTRAINT "payer_stats_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payer_stats" ADD CONSTRAINT "payer_stats_payer_id_fkey" FOREIGN KEY ("payer_id") REFERENCES "payer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scribe_session" ADD CONSTRAINT "scribe_session_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scribe_session" ADD CONSTRAINT "scribe_session_encounter_id_fkey" FOREIGN KEY ("encounter_id") REFERENCES "encounter"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scribe_session" ADD CONSTRAINT "scribe_session_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consultation_note" ADD CONSTRAINT "consultation_note_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consultation_note" ADD CONSTRAINT "consultation_note_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consultation_note" ADD CONSTRAINT "consultation_note_encounter_id_fkey" FOREIGN KEY ("encounter_id") REFERENCES "encounter"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consultation_note" ADD CONSTRAINT "consultation_note_scribe_session_id_fkey" FOREIGN KEY ("scribe_session_id") REFERENCES "scribe_session"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consultation_note" ADD CONSTRAINT "consultation_note_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consultation_note" ADD CONSTRAINT "consultation_note_parent_note_id_fkey" FOREIGN KEY ("parent_note_id") REFERENCES "consultation_note"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consultation_note" ADD CONSTRAINT "consultation_note_signed_by_fkey" FOREIGN KEY ("signed_by") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "note_section" ADD CONSTRAINT "note_section_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "note_section" ADD CONSTRAINT "note_section_note_id_fkey" FOREIGN KEY ("note_id") REFERENCES "consultation_note"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "note_section" ADD CONSTRAINT "note_section_authored_by_fkey" FOREIGN KEY ("authored_by") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_order" ADD CONSTRAINT "service_order_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_order" ADD CONSTRAINT "service_order_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_order" ADD CONSTRAINT "service_order_encounter_id_fkey" FOREIGN KEY ("encounter_id") REFERENCES "encounter"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_order" ADD CONSTRAINT "service_order_note_id_fkey" FOREIGN KEY ("note_id") REFERENCES "consultation_note"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_order" ADD CONSTRAINT "service_order_code_fkey" FOREIGN KEY ("code") REFERENCES "dict_cpt"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_order" ADD CONSTRAINT "service_order_ordered_by_fkey" FOREIGN KEY ("ordered_by") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_check" ADD CONSTRAINT "eligibility_check_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_check" ADD CONSTRAINT "eligibility_check_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_check" ADD CONSTRAINT "eligibility_check_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_check" ADD CONSTRAINT "eligibility_check_coverage_id_fkey" FOREIGN KEY ("coverage_id") REFERENCES "coverage"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_check" ADD CONSTRAINT "eligibility_check_agent_run_id_fkey" FOREIGN KEY ("agent_run_id") REFERENCES "agent_run"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_check" ADD CONSTRAINT "eligibility_check_resolved_by_id_fkey" FOREIGN KEY ("resolved_by_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_check_item" ADD CONSTRAINT "eligibility_check_item_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_check_item" ADD CONSTRAINT "eligibility_check_item_eligibility_check_id_fkey" FOREIGN KEY ("eligibility_check_id") REFERENCES "eligibility_check"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_check_item" ADD CONSTRAINT "eligibility_check_item_rule_applied_fkey" FOREIGN KEY ("rule_applied") REFERENCES "rule"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_benefit" ADD CONSTRAINT "eligibility_benefit_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_benefit" ADD CONSTRAINT "eligibility_benefit_eligibility_check_id_fkey" FOREIGN KEY ("eligibility_check_id") REFERENCES "eligibility_check"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_candidate" ADD CONSTRAINT "eligibility_candidate_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_candidate" ADD CONSTRAINT "eligibility_candidate_eligibility_check_id_fkey" FOREIGN KEY ("eligibility_check_id") REFERENCES "eligibility_check"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_routing_intent" ADD CONSTRAINT "eligibility_routing_intent_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_routing_intent" ADD CONSTRAINT "eligibility_routing_intent_eligibility_check_id_fkey" FOREIGN KEY ("eligibility_check_id") REFERENCES "eligibility_check"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_routing_intent" ADD CONSTRAINT "eligibility_routing_intent_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_bypass" ADD CONSTRAINT "eligibility_bypass_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_bypass" ADD CONSTRAINT "eligibility_bypass_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_bypass" ADD CONSTRAINT "eligibility_bypass_bypass_check_id_fkey" FOREIGN KEY ("bypass_check_id") REFERENCES "eligibility_check"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_bypass" ADD CONSTRAINT "eligibility_bypass_authorized_by_fkey" FOREIGN KEY ("authorized_by") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_bypass" ADD CONSTRAINT "eligibility_bypass_reconciliation_check_id_fkey" FOREIGN KEY ("reconciliation_check_id") REFERENCES "eligibility_check"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_review" ADD CONSTRAINT "eligibility_review_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_review" ADD CONSTRAINT "eligibility_review_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_review" ADD CONSTRAINT "eligibility_review_eligibility_check_id_fkey" FOREIGN KEY ("eligibility_check_id") REFERENCES "eligibility_check"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eligibility_review" ADD CONSTRAINT "eligibility_review_reviewer_id_fkey" FOREIGN KEY ("reviewer_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "authorization_request" ADD CONSTRAINT "authorization_request_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "authorization_request" ADD CONSTRAINT "authorization_request_service_order_id_fkey" FOREIGN KEY ("service_order_id") REFERENCES "service_order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rule_layer_result" ADD CONSTRAINT "rule_layer_result_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rule_layer_result" ADD CONSTRAINT "rule_layer_result_authorization_request_id_fkey" FOREIGN KEY ("authorization_request_id") REFERENCES "authorization_request"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rule_layer_result" ADD CONSTRAINT "rule_layer_result_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "rule"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rule_layer_result" ADD CONSTRAINT "rule_layer_result_ruleVersionId_fkey" FOREIGN KEY ("ruleVersionId") REFERENCES "rule_version"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_requirement" ADD CONSTRAINT "document_requirement_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_requirement" ADD CONSTRAINT "document_requirement_authorization_request_id_fkey" FOREIGN KEY ("authorization_request_id") REFERENCES "authorization_request"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_requirement" ADD CONSTRAINT "document_requirement_supporting_doc_id_fkey" FOREIGN KEY ("supporting_doc_id") REFERENCES "supporting_doc"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "preauth_review" ADD CONSTRAINT "preauth_review_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "preauth_review" ADD CONSTRAINT "preauth_review_authorization_request_id_fkey" FOREIGN KEY ("authorization_request_id") REFERENCES "authorization_request"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prior_auth_policy" ADD CONSTRAINT "prior_auth_policy_service_code_fkey" FOREIGN KEY ("service_code") REFERENCES "dict_cpt"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "case_status_history" ADD CONSTRAINT "case_status_history_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "case_status_history" ADD CONSTRAINT "case_status_history_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "case_status_history" ADD CONSTRAINT "case_status_history_reason_category_fkey" FOREIGN KEY ("reason_category") REFERENCES "resolution_category"("key") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supporting_doc" ADD CONSTRAINT "supporting_doc_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "supporting_doc" ADD CONSTRAINT "supporting_doc_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referral" ADD CONSTRAINT "referral_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referral" ADD CONSTRAINT "referral_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referral" ADD CONSTRAINT "referral_payer_id_fkey" FOREIGN KEY ("payer_id") REFERENCES "payer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "referral" ADD CONSTRAINT "referral_diagnosis_code_fkey" FOREIGN KEY ("diagnosis_code") REFERENCES "dict_icd10cm"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stay" ADD CONSTRAINT "stay_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stay" ADD CONSTRAINT "stay_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stay" ADD CONSTRAINT "stay_coverage_id_fkey" FOREIGN KEY ("coverage_id") REFERENCES "coverage"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stay" ADD CONSTRAINT "stay_drg_code_fkey" FOREIGN KEY ("drg_code") REFERENCES "drg_pricing"("irdrg_code") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission_info" ADD CONSTRAINT "admission_info_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission_info" ADD CONSTRAINT "admission_info_stay_id_fkey" FOREIGN KEY ("stay_id") REFERENCES "stay"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "concurrent_review" ADD CONSTRAINT "concurrent_review_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "concurrent_review" ADD CONSTRAINT "concurrent_review_stay_id_fkey" FOREIGN KEY ("stay_id") REFERENCES "stay"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "concurrent_review" ADD CONSTRAINT "concurrent_review_reviewer_id_fkey" FOREIGN KEY ("reviewer_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discharge_summary" ADD CONSTRAINT "discharge_summary_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discharge_summary" ADD CONSTRAINT "discharge_summary_stay_id_fkey" FOREIGN KEY ("stay_id") REFERENCES "stay"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discharge_summary" ADD CONSTRAINT "discharge_summary_drg_code_fkey" FOREIGN KEY ("drg_code") REFERENCES "drg_pricing"("irdrg_code") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "discharge_summary" ADD CONSTRAINT "discharge_summary_recorded_by_fkey" FOREIGN KEY ("recorded_by") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stay_coverage" ADD CONSTRAINT "stay_coverage_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stay_coverage" ADD CONSTRAINT "stay_coverage_stay_id_fkey" FOREIGN KEY ("stay_id") REFERENCES "stay"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "remittance" ADD CONSTRAINT "remittance_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "remittance" ADD CONSTRAINT "remittance_claim_submission_id_fkey" FOREIGN KEY ("claim_submission_id") REFERENCES "claim_submission"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "remit_line" ADD CONSTRAINT "remit_line_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "remit_line" ADD CONSTRAINT "remit_line_remittance_id_fkey" FOREIGN KEY ("remittance_id") REFERENCES "remittance"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "remit_line" ADD CONSTRAINT "remit_line_denial_code_fkey" FOREIGN KEY ("denial_code") REFERENCES "denial_code"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "remit_line" ADD CONSTRAINT "remit_line_service_line_id_fkey" FOREIGN KEY ("service_line_id") REFERENCES "service_line"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation" ADD CONSTRAINT "reconciliation_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation" ADD CONSTRAINT "reconciliation_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation" ADD CONSTRAINT "reconciliation_payer_id_fkey" FOREIGN KEY ("payer_id") REFERENCES "payer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation" ADD CONSTRAINT "reconciliation_remittance_id_fkey" FOREIGN KEY ("remittance_id") REFERENCES "remittance"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reconciliation" ADD CONSTRAINT "reconciliation_agent_decision_id_fkey" FOREIGN KEY ("agent_decision_id") REFERENCES "agent_decision"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "variance" ADD CONSTRAINT "variance_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "variance" ADD CONSTRAINT "variance_reconciliation_id_fkey" FOREIGN KEY ("reconciliation_id") REFERENCES "reconciliation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "variance" ADD CONSTRAINT "variance_remit_line_id_fkey" FOREIGN KEY ("remit_line_id") REFERENCES "remit_line"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "variance" ADD CONSTRAINT "variance_service_line_id_fkey" FOREIGN KEY ("service_line_id") REFERENCES "service_line"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "variance" ADD CONSTRAINT "variance_denial_code_fkey" FOREIGN KEY ("denial_code") REFERENCES "denial_code"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "variance" ADD CONSTRAINT "variance_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "variance" ADD CONSTRAINT "variance_appeal_id_fkey" FOREIGN KEY ("appeal_id") REFERENCES "appeal"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recon_exception" ADD CONSTRAINT "recon_exception_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recon_exception" ADD CONSTRAINT "recon_exception_reconciliation_id_fkey" FOREIGN KEY ("reconciliation_id") REFERENCES "reconciliation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recon_exception" ADD CONSTRAINT "recon_exception_service_line_id_fkey" FOREIGN KEY ("service_line_id") REFERENCES "service_line"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recon_exception" ADD CONSTRAINT "recon_exception_remit_line_id_fkey" FOREIGN KEY ("remit_line_id") REFERENCES "remit_line"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recon_exception" ADD CONSTRAINT "recon_exception_resolved_by_fkey" FOREIGN KEY ("resolved_by") REFERENCES "app_user"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "denial_case" ADD CONSTRAINT "denial_case_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "denial_case" ADD CONSTRAINT "denial_case_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "denial_case" ADD CONSTRAINT "denial_case_payer_id_fkey" FOREIGN KEY ("payer_id") REFERENCES "payer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "denial_case" ADD CONSTRAINT "denial_case_denial_code_fkey" FOREIGN KEY ("denial_code") REFERENCES "denial_code"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appeal" ADD CONSTRAINT "appeal_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appeal" ADD CONSTRAINT "appeal_denial_case_id_fkey" FOREIGN KEY ("denial_case_id") REFERENCES "denial_case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "complaint_case" ADD CONSTRAINT "complaint_case_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "complaint_case" ADD CONSTRAINT "complaint_case_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recovery_case" ADD CONSTRAINT "recovery_case_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recovery_case" ADD CONSTRAINT "recovery_case_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hical_report" ADD CONSTRAINT "hical_report_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hical_report" ADD CONSTRAINT "hical_report_recovery_case_id_fkey" FOREIGN KEY ("recovery_case_id") REFERENCES "recovery_case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hical_report" ADD CONSTRAINT "hical_report_denial_case_id_fkey" FOREIGN KEY ("denial_case_id") REFERENCES "denial_case"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence_item" ADD CONSTRAINT "evidence_item_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence_item" ADD CONSTRAINT "evidence_item_denial_case_id_fkey" FOREIGN KEY ("denial_case_id") REFERENCES "denial_case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appeal_assignment" ADD CONSTRAINT "appeal_assignment_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appeal_assignment" ADD CONSTRAINT "appeal_assignment_denial_case_id_fkey" FOREIGN KEY ("denial_case_id") REFERENCES "denial_case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "denial_case_history" ADD CONSTRAINT "denial_case_history_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "denial_case_history" ADD CONSTRAINT "denial_case_history_denial_case_id_fkey" FOREIGN KEY ("denial_case_id") REFERENCES "denial_case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hical_submission" ADD CONSTRAINT "hical_submission_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "hical_submission" ADD CONSTRAINT "hical_submission_denial_case_id_fkey" FOREIGN KEY ("denial_case_id") REFERENCES "denial_case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_run" ADD CONSTRAINT "agent_run_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_run" ADD CONSTRAINT "agent_run_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_run" ADD CONSTRAINT "agent_run_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "model_invocation_log" ADD CONSTRAINT "model_invocation_log_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_decision" ADD CONSTRAINT "agent_decision_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_decision" ADD CONSTRAINT "agent_decision_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_decision" ADD CONSTRAINT "agent_decision_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_decision" ADD CONSTRAINT "agent_decision_agent_run_id_fkey" FOREIGN KEY ("agent_run_id") REFERENCES "agent_run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "agent_decision" ADD CONSTRAINT "agent_decision_model_invocation_id_fkey" FOREIGN KEY ("model_invocation_id") REFERENCES "model_invocation_log"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_invocation" ADD CONSTRAINT "ai_invocation_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_invocation" ADD CONSTRAINT "ai_invocation_agent_run_id_fkey" FOREIGN KEY ("agent_run_id") REFERENCES "agent_run"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_invocation" ADD CONSTRAINT "ai_invocation_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visit"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ai_invocation" ADD CONSTRAINT "ai_invocation_eligibility_check_id_fkey" FOREIGN KEY ("eligibility_check_id") REFERENCES "eligibility_check"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shadow_comparison" ADD CONSTRAINT "shadow_comparison_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shadow_comparison" ADD CONSTRAINT "shadow_comparison_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "divergence" ADD CONSTRAINT "divergence_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "divergence" ADD CONSTRAINT "divergence_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "divergence" ADD CONSTRAINT "divergence_shadow_comparison_id_fkey" FOREIGN KEY ("shadow_comparison_id") REFERENCES "shadow_comparison"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "divergence_resolution" ADD CONSTRAINT "divergence_resolution_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "divergence_resolution" ADD CONSTRAINT "divergence_resolution_divergence_id_fkey" FOREIGN KEY ("divergence_id") REFERENCES "divergence"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "divergence_resolution" ADD CONSTRAINT "divergence_resolution_category_fkey" FOREIGN KEY ("category") REFERENCES "resolution_category"("key") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "divergence_resolution" ADD CONSTRAINT "divergence_resolution_created_rule_id_fkey" FOREIGN KEY ("created_rule_id") REFERENCES "rule"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "divergence_resolution" ADD CONSTRAINT "divergence_resolution_resolved_by_fkey" FOREIGN KEY ("resolved_by") REFERENCES "app_user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "graduation_cell" ADD CONSTRAINT "graduation_cell_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learning_event" ADD CONSTRAINT "learning_event_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rule" ADD CONSTRAINT "rule_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rule_version" ADD CONSTRAINT "rule_version_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "rule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admission_rule" ADD CONSTRAINT "admission_rule_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "impact_metric" ADD CONSTRAINT "impact_metric_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification" ADD CONSTRAINT "notification_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification" ADD CONSTRAINT "notification_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dashboard_snapshot" ADD CONSTRAINT "dashboard_snapshot_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document" ADD CONSTRAINT "document_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_access_log" ADD CONSTRAINT "document_access_log_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "document_access_log" ADD CONSTRAINT "document_access_log_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "document"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rag_embedding" ADD CONSTRAINT "rag_embedding_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "token_vault" ADD CONSTRAINT "token_vault_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "integration_connections" ADD CONSTRAINT "integration_connections_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "edch_correlation" ADD CONSTRAINT "edch_correlation_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "edch_correlation" ADD CONSTRAINT "edch_correlation_eligibility_check_id_fkey" FOREIGN KEY ("eligibility_check_id") REFERENCES "eligibility_check"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "edch_correlation" ADD CONSTRAINT "edch_correlation_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "edch_correlation" ADD CONSTRAINT "edch_correlation_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "edch_inbound_message" ADD CONSTRAINT "edch_inbound_message_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "edch_inbound_message" ADD CONSTRAINT "edch_inbound_message_edch_correlation_id_fkey" FOREIGN KEY ("edch_correlation_id") REFERENCES "edch_correlation"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "edch_inbound_message" ADD CONSTRAINT "edch_inbound_message_duplicate_of_id_fkey" FOREIGN KEY ("duplicate_of_id") REFERENCES "edch_inbound_message"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "canonical_quarantine" ADD CONSTRAINT "canonical_quarantine_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;


CREATE TABLE "remittance" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "claim_submission_id" UUID NOT NULL,
    "payment_reference" TEXT NOT NULL,
    "transaction_reference" TEXT,
    "id_payer" TEXT,
    "date_settlement" DATE NOT NULL,
    "xml_s3_key" TEXT NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "parse_status" VARCHAR(32) NOT NULL DEFAULT 'PARSED',
    "parse_error" TEXT,
    "era_meta" JSONB NOT NULL DEFAULT '{}',
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),
    CONSTRAINT "remittance_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "remit_line" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "remittance_id" UUID NOT NULL,
    "activity_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "net_aed" DECIMAL(12,2) NOT NULL,
    "payment_amount_aed" DECIMAL(12,2) NOT NULL,
    "variance_aed" DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    "denial_code" TEXT,
    "status" VARCHAR(32) NOT NULL,
    "service_line_id" UUID,
    "adjustment_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "remit_line_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "reconciliation" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "claim_id" TEXT NOT NULL,
    "payer_id" UUID NOT NULL,
    "billed_aed" DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    "paid_aed" DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    "variance_aed" DECIMAL(12,2) NOT NULL DEFAULT 0.00,
    "status" VARCHAR(32) NOT NULL DEFAULT 'UNMATCHED',
    "posted_at" TIMESTAMP(3),
    "remittance_id" UUID,
    "agent_decision_id" UUID,
    "investigation_status" VARCHAR(32) NOT NULL DEFAULT 'NONE',
    "created_by" VARCHAR(128) NOT NULL DEFAULT '',
    "updated_by" VARCHAR(128) NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),
    CONSTRAINT "reconciliation_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "remittance_tenant_id_claim_submission_id_idx" ON "remittance"("tenant_id", "claim_submission_id");
CREATE INDEX "remittance_payment_reference_idx" ON "remittance"("payment_reference");
CREATE INDEX "remittance_tenant_id_parse_status_idx" ON "remittance"("tenant_id", "parse_status");
CREATE INDEX "remittance_tenant_id_transaction_reference_idx" ON "remittance"("tenant_id", "transaction_reference");
CREATE UNIQUE INDEX "remittance_tenant_id_payment_reference_claim_submission_id_key" ON "remittance"("tenant_id", "payment_reference", "claim_submission_id");
CREATE INDEX "remit_line_tenant_id_remittance_id_idx" ON "remit_line"("tenant_id", "remittance_id");
CREATE INDEX "remit_line_denial_code_idx" ON "remit_line"("denial_code");
CREATE INDEX "remit_line_service_line_id_idx" ON "remit_line"("service_line_id");
CREATE INDEX "reconciliation_tenant_id_case_id_idx" ON "reconciliation"("tenant_id", "case_id");
CREATE INDEX "reconciliation_tenant_id_claim_id_idx" ON "reconciliation"("tenant_id", "claim_id");
CREATE INDEX "reconciliation_tenant_id_status_idx" ON "reconciliation"("tenant_id", "status");
CREATE INDEX "reconciliation_payer_id_idx" ON "reconciliation"("payer_id");
CREATE INDEX "reconciliation_tenant_id_investigation_status_idx" ON "reconciliation"("tenant_id", "investigation_status");

ALTER TABLE "remittance" ADD CONSTRAINT "remittance_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "remittance" ADD CONSTRAINT "remittance_claim_submission_id_fkey" FOREIGN KEY ("claim_submission_id") REFERENCES "claim_submission"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "remit_line" ADD CONSTRAINT "remit_line_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "remit_line" ADD CONSTRAINT "remit_line_remittance_id_fkey" FOREIGN KEY ("remittance_id") REFERENCES "remittance"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "remit_line" ADD CONSTRAINT "remit_line_denial_code_fkey" FOREIGN KEY ("denial_code") REFERENCES "denial_code"("code") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "remit_line" ADD CONSTRAINT "remit_line_service_line_id_fkey" FOREIGN KEY ("service_line_id") REFERENCES "service_line"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "reconciliation" ADD CONSTRAINT "reconciliation_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "reconciliation" ADD CONSTRAINT "reconciliation_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "reconciliation" ADD CONSTRAINT "reconciliation_payer_id_fkey" FOREIGN KEY ("payer_id") REFERENCES "payer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "reconciliation" ADD CONSTRAINT "reconciliation_remittance_id_fkey" FOREIGN KEY ("remittance_id") REFERENCES "remittance"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "reconciliation" ADD CONSTRAINT "reconciliation_agent_decision_id_fkey" FOREIGN KEY ("agent_decision_id") REFERENCES "agent_decision"("id") ON DELETE SET NULL ON UPDATE CASCADE;
