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
CREATE TYPE "ActivityCodeSystem" AS ENUM ('CPT', 'DHA');

-- CreateTable
CREATE TABLE "tenant" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "tenant_pkey" PRIMARY KEY ("id")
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
CREATE TABLE "case" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_ref" TEXT NOT NULL,
    "payer_id" UUID NOT NULL,
    "submission_status" "CaseSubmissionStatus" NOT NULL DEFAULT 'NotReady',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),
    "created_by" TEXT NOT NULL DEFAULT '',
    "updated_by" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "case_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "diagnosis" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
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
    "case_id" UUID NOT NULL,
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

    CONSTRAINT "service_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_event" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID,
    "action" TEXT NOT NULL,
    "actor" TEXT NOT NULL DEFAULT '',
    "detail" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_event_pkey" PRIMARY KEY ("id")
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

-- CreateIndex
CREATE UNIQUE INDEX "payer_payer_code_key" ON "payer"("payer_code");

-- CreateIndex
CREATE UNIQUE INDEX "tpa_tpa_code_key" ON "tpa"("tpa_code");

-- CreateIndex
CREATE INDEX "case_tenant_id_submission_status_idx" ON "case"("tenant_id", "submission_status");

-- CreateIndex
CREATE UNIQUE INDEX "uniq_case_tenant_case_ref" ON "case"("tenant_id", "case_ref");

-- CreateIndex
CREATE INDEX "diagnosis_tenant_id_case_id_idx" ON "diagnosis"("tenant_id", "case_id");

-- CreateIndex
CREATE UNIQUE INDEX "uniq_diagnosis_case_ordinal" ON "diagnosis"("case_id", "ordinal");

-- CreateIndex
CREATE INDEX "service_line_tenant_id_case_id_idx" ON "service_line"("tenant_id", "case_id");

-- CreateIndex
CREATE INDEX "audit_event_tenant_id_case_id_idx" ON "audit_event"("tenant_id", "case_id");

-- CreateIndex
CREATE INDEX "audit_event_tenant_id_action_idx" ON "audit_event"("tenant_id", "action");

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

-- AddForeignKey
ALTER TABLE "case" ADD CONSTRAINT "case_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "case" ADD CONSTRAINT "case_payer_id_fkey" FOREIGN KEY ("payer_id") REFERENCES "payer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "diagnosis" ADD CONSTRAINT "diagnosis_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "diagnosis" ADD CONSTRAINT "diagnosis_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_line" ADD CONSTRAINT "service_line_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "service_line" ADD CONSTRAINT "service_line_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_event" ADD CONSTRAINT "audit_event_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_event" ADD CONSTRAINT "audit_event_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE SET NULL ON UPDATE CASCADE;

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
