-- WP-71/72 upstream: Case status, eligibility, documentation queries, coverage/TPA routing.

CREATE TYPE "CaseStatus" AS ENUM ('Pending', 'Approved', 'Overridden', 'Escalated');
CREATE TYPE "QueryStatus" AS ENUM ('Open', 'Closed');
CREATE TYPE "EligibilityOutcome" AS ENUM ('Pending', 'Eligible', 'Ambiguous', 'NotEligible', 'Bypassed');

ALTER TABLE "tenant" ADD COLUMN IF NOT EXISTS "facility_license" TEXT;

CREATE TABLE "coverage" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "payer_id" UUID NOT NULL,
    "tpa_id" UUID,
    "member_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),
    CONSTRAINT "coverage_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "visit" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "eligibility_state" "EligibilityOutcome" NOT NULL DEFAULT 'Pending',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),
    CONSTRAINT "visit_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "documentation_query" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "QueryStatus" NOT NULL DEFAULT 'Open',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "documentation_query_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "case" ADD COLUMN IF NOT EXISTS "coverage_id" UUID;
ALTER TABLE "case" ADD COLUMN IF NOT EXISTS "visit_id" UUID;
ALTER TABLE "case" ADD COLUMN IF NOT EXISTS "status" "CaseStatus" NOT NULL DEFAULT 'Pending';

CREATE INDEX "coverage_tenant_id_idx" ON "coverage"("tenant_id");
CREATE INDEX "visit_tenant_id_idx" ON "visit"("tenant_id");
CREATE INDEX "documentation_query_tenant_id_case_id_status_idx" ON "documentation_query"("tenant_id", "case_id", "status");
CREATE INDEX "case_tenant_id_status_idx" ON "case"("tenant_id", "status");

ALTER TABLE "coverage" ADD CONSTRAINT "coverage_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "coverage" ADD CONSTRAINT "coverage_payer_id_fkey" FOREIGN KEY ("payer_id") REFERENCES "payer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "coverage" ADD CONSTRAINT "coverage_tpa_id_fkey" FOREIGN KEY ("tpa_id") REFERENCES "tpa"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "visit" ADD CONSTRAINT "visit_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "documentation_query" ADD CONSTRAINT "documentation_query_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "documentation_query" ADD CONSTRAINT "documentation_query_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "case" ADD CONSTRAINT "case_coverage_id_fkey" FOREIGN KEY ("coverage_id") REFERENCES "coverage"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "case" ADD CONSTRAINT "case_visit_id_fkey" FOREIGN KEY ("visit_id") REFERENCES "visit"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Seed mock BRVR rules (ledger item #2) — idempotent via ON CONFLICT.
INSERT INTO "brvr_rule" ("id", "ecl_vr_id", "object", "element", "rule", "transactions", "local", "created_at", "updated_at")
VALUES
  (gen_random_uuid(), 'ECL-VR-017', 'Diagnosis', 'Type', 'A claim must have exactly one Principal Diagnosis.', '["Claim.Submission"]', true, NOW(), NOW()),
  (gen_random_uuid(), 'ECL-VR-014', 'Claim', 'Gross', 'Gross amount must be greater than or equal to PatientShare + Net.', '["Claim.Submission"]', true, NOW(), NOW()),
  (gen_random_uuid(), 'ECL-VR-043', 'Activity', 'Clinician', 'Clinician ID must be a valid DHA license format.', '["Claim.Submission"]', true, NOW(), NOW())
ON CONFLICT ("ecl_vr_id") DO NOTHING;
