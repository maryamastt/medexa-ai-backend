-- WP-24 / WP-25 Step 1: Encounter ownership + SupportingDocument foundation.
-- Forward-only from Group H schema. case_id remains nullable until WP-31.

CREATE TYPE "DocumentKind" AS ENUM (
    'REFERRAL_LETTER',
    'LAB_REPORT',
    'IMAGING',
    'CLINICAL_NOTES',
    'CONSENT'
);

CREATE TYPE "DocumentScanStatus" AS ENUM (
    'PENDING_SCAN',
    'CLEAN',
    'QUARANTINED'
);

ALTER TABLE "encounter" ADD COLUMN "visit_id" UUID;
ALTER TABLE "encounter" ADD COLUMN "case_id" UUID;
ALTER TABLE "encounter" ADD COLUMN "clinician_id" TEXT NOT NULL DEFAULT '';
ALTER TABLE "encounter" ADD COLUMN "attested_at" TIMESTAMP(3);
ALTER TABLE "encounter" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "encounter" ADD COLUMN "created_by" TEXT NOT NULL DEFAULT '';
ALTER TABLE "encounter" ADD COLUMN "updated_by" TEXT NOT NULL DEFAULT '';

CREATE INDEX "encounter_tenant_id_patient_id_idx" ON "encounter"("tenant_id", "patient_id");
CREATE INDEX "encounter_tenant_id_start_at_idx" ON "encounter"("tenant_id", "start_at");
CREATE INDEX "encounter_case_id_idx" ON "encounter"("case_id");

ALTER TABLE "encounter" ADD CONSTRAINT "encounter_visit_id_fkey"
    FOREIGN KEY ("visit_id") REFERENCES "visit"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "encounter" ADD CONSTRAINT "encounter_case_id_fkey"
    FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "diagnosis" DROP CONSTRAINT IF EXISTS "diagnosis_case_id_fkey";
ALTER TABLE "diagnosis" ALTER COLUMN "case_id" DROP NOT NULL;
ALTER TABLE "diagnosis" ADD COLUMN "encounter_id" UUID;

CREATE UNIQUE INDEX "uniq_diagnosis_encounter_ordinal" ON "diagnosis"("encounter_id", "ordinal");
CREATE INDEX "diagnosis_tenant_id_encounter_id_idx" ON "diagnosis"("tenant_id", "encounter_id");

ALTER TABLE "diagnosis" ADD CONSTRAINT "diagnosis_case_id_fkey"
    FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "diagnosis" ADD CONSTRAINT "diagnosis_encounter_id_fkey"
    FOREIGN KEY ("encounter_id") REFERENCES "encounter"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "service_line" DROP CONSTRAINT IF EXISTS "service_line_case_id_fkey";
ALTER TABLE "service_line" ALTER COLUMN "case_id" DROP NOT NULL;
ALTER TABLE "service_line" ADD COLUMN "encounter_id" UUID;

CREATE INDEX "service_line_tenant_id_encounter_id_idx" ON "service_line"("tenant_id", "encounter_id");

ALTER TABLE "service_line" ADD CONSTRAINT "service_line_case_id_fkey"
    FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "service_line" ADD CONSTRAINT "service_line_encounter_id_fkey"
    FOREIGN KEY ("encounter_id") REFERENCES "encounter"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "activity_observation" ADD COLUMN "file_s3_key" TEXT;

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

CREATE INDEX "supporting_document_tenant_id_encounter_id_idx"
    ON "supporting_document"("tenant_id", "encounter_id");
CREATE INDEX "supporting_document_tenant_id_case_id_idx"
    ON "supporting_document"("tenant_id", "case_id");
CREATE INDEX "supporting_document_tenant_id_scan_status_idx"
    ON "supporting_document"("tenant_id", "scan_status");
CREATE INDEX "supporting_document_service_line_id_idx"
    ON "supporting_document"("service_line_id");

ALTER TABLE "supporting_document" ADD CONSTRAINT "supporting_document_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "supporting_document" ADD CONSTRAINT "supporting_document_encounter_id_fkey"
    FOREIGN KEY ("encounter_id") REFERENCES "encounter"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "supporting_document" ADD CONSTRAINT "supporting_document_case_id_fkey"
    FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "supporting_document" ADD CONSTRAINT "supporting_document_service_line_id_fkey"
    FOREIGN KEY ("service_line_id") REFERENCES "service_line"("id") ON DELETE SET NULL ON UPDATE CASCADE;
