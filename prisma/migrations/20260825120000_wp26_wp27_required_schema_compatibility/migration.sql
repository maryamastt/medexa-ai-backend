-- WP-26/WP-27 required schema compatibility migration.
-- Forward-only, safe on the identified legacy schema, and compatible with an already-current schema.

-- WP-26: encrypted canonical resource quarantine.
CREATE TABLE IF NOT EXISTS "canonical_quarantine" (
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

CREATE INDEX IF NOT EXISTS "canonical_quarantine_tenant_id_resource_type_created_at_idx"
    ON "canonical_quarantine"("tenant_id", "resource_type", "created_at");

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'canonical_quarantine_tenant_id_fkey'
      AND conrelid = 'public.canonical_quarantine'::regclass
  ) THEN
    ALTER TABLE "canonical_quarantine"
      ADD CONSTRAINT "canonical_quarantine_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- Current Patient Prisma projections include these nullable compatibility fields.
-- Existing encrypted PHI is deliberately not decrypted or fabricated for backfill.
ALTER TABLE "patient" ADD COLUMN IF NOT EXISTS "emirates_id" TEXT;
ALTER TABLE "patient" ADD COLUMN IF NOT EXISTS "full_name" TEXT;

-- WP-27: current DenialCode shape. Preserve the legacy `family` column.
ALTER TABLE "denial_code" ADD COLUMN IF NOT EXISTS "root_cause_family" VARCHAR(8);
ALTER TABLE "denial_code" ADD COLUMN IF NOT EXISTS "evidence_category" VARCHAR(100);
ALTER TABLE "denial_code" ADD COLUMN IF NOT EXISTS "fwa_flag" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "denial_code" ADD COLUMN IF NOT EXISTS "payer_specific_note" TEXT;
ALTER TABLE "denial_code" ADD COLUMN IF NOT EXISTS "effective_from" DATE;
ALTER TABLE "denial_code" ADD COLUMN IF NOT EXISTS "effective_to" DATE;
ALTER TABLE "denial_code" ADD COLUMN IF NOT EXISTS "imported_at" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP;

DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'denial_code' AND column_name = 'family'
  ) THEN
    ALTER TABLE "denial_code" ALTER COLUMN "family" SET DEFAULT 'CODE';
    UPDATE "denial_code"
    SET "root_cause_family" = "family"
    WHERE "root_cause_family" IS NULL;
  END IF;

  UPDATE "denial_code"
  SET "imported_at" = CURRENT_TIMESTAMP
  WHERE "imported_at" IS NULL;

  IF NOT EXISTS (SELECT 1 FROM "denial_code" WHERE "root_cause_family" IS NULL) THEN
    ALTER TABLE "denial_code" ALTER COLUMN "root_cause_family" SET NOT NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "denial_code" WHERE "imported_at" IS NULL) THEN
    ALTER TABLE "denial_code" ALTER COLUMN "imported_at" SET NOT NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "denial_code_root_cause_family_idx"
    ON "denial_code"("root_cause_family");

-- Prisma defaults used by deterministic reference inserts.
ALTER TABLE "dict_icd10cm" ALTER COLUMN "active" SET DEFAULT true;
ALTER TABLE "dict_cpt" ALTER COLUMN "active" SET DEFAULT true;
ALTER TABLE "dict_ddc" ALTER COLUMN "active" SET DEFAULT true;
ALTER TABLE "dict_irdrg" ALTER COLUMN "active" SET DEFAULT true;

-- Encounter-owned clinical records (WP-24/WP-25 prerequisites used by WP-26/WP-27).
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public' AND t.typname = 'EncounterType'
  ) THEN
    CREATE TYPE public."EncounterType" AS ENUM ('Outpatient', 'Inpatient', 'Emergency', 'DayCase');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public' AND t.typname = 'DiagnosisType'
  ) THEN
    CREATE TYPE public."DiagnosisType" AS ENUM ('Principal', 'Secondary', 'Admitting');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public' AND t.typname = 'ActivityCodeSystem'
  ) THEN
    CREATE TYPE public."ActivityCodeSystem" AS ENUM ('CPT', 'DHA');
  END IF;
END $$;

DO $$ BEGIN
  IF (SELECT udt_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'encounter' AND column_name = 'encounter_type') <> 'EncounterType' THEN
    IF EXISTS (
      SELECT 1 FROM "encounter"
      WHERE upper("encounter_type") NOT IN ('OUTPATIENT', 'INPATIENT', 'EMERGENCY', 'DAYCASE', 'DAY_CASE')
    ) THEN
      RAISE EXCEPTION 'Unsafe EncounterType conversion: unrecognized legacy values exist';
    END IF;
    ALTER TABLE "encounter" ALTER COLUMN "encounter_type" DROP DEFAULT;
    ALTER TABLE "encounter" ALTER COLUMN "encounter_type" TYPE "EncounterType"
      USING (CASE upper("encounter_type")
        WHEN 'OUTPATIENT' THEN 'Outpatient'
        WHEN 'INPATIENT' THEN 'Inpatient'
        WHEN 'EMERGENCY' THEN 'Emergency'
        WHEN 'DAYCASE' THEN 'DayCase'
        WHEN 'DAY_CASE' THEN 'DayCase'
      END)::"EncounterType";
    ALTER TABLE "encounter" ALTER COLUMN "encounter_type" SET DEFAULT 'Outpatient';
  END IF;

  IF (SELECT udt_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'diagnosis' AND column_name = 'type') <> 'DiagnosisType' THEN
    IF EXISTS (
      SELECT 1 FROM "diagnosis"
      WHERE upper("type") NOT IN ('PRINCIPAL', 'SECONDARY', 'ADMITTING')
    ) THEN
      RAISE EXCEPTION 'Unsafe DiagnosisType conversion: unrecognized legacy values exist';
    END IF;
    ALTER TABLE "diagnosis" ALTER COLUMN "type" TYPE "DiagnosisType"
      USING (CASE upper("type")
        WHEN 'PRINCIPAL' THEN 'Principal'
        WHEN 'SECONDARY' THEN 'Secondary'
        WHEN 'ADMITTING' THEN 'Admitting'
      END)::"DiagnosisType";
  END IF;

  IF (SELECT udt_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'service_line' AND column_name = 'code_system') <> 'ActivityCodeSystem' THEN
    IF EXISTS (
      SELECT 1 FROM "service_line" WHERE upper("code_system") NOT IN ('CPT', 'DHA')
    ) THEN
      RAISE EXCEPTION 'Unsafe ActivityCodeSystem conversion: unrecognized legacy values exist';
    END IF;
    ALTER TABLE "service_line" ALTER COLUMN "code_system" DROP DEFAULT;
    ALTER TABLE "service_line" ALTER COLUMN "code_system" TYPE "ActivityCodeSystem"
      USING upper("code_system")::"ActivityCodeSystem";
    ALTER TABLE "service_line" ALTER COLUMN "code_system" SET DEFAULT 'CPT';
  END IF;
END $$;

ALTER TABLE "encounter" ADD COLUMN IF NOT EXISTS "visit_id" UUID;
ALTER TABLE "encounter" ADD COLUMN IF NOT EXISTS "coverage_id" UUID;
ALTER TABLE "encounter" ADD COLUMN IF NOT EXISTS "attested_at" TIMESTAMP(3);
ALTER TABLE "encounter" ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS "encounter_tenant_id_patient_id_idx"
    ON "encounter"("tenant_id", "patient_id");
CREATE INDEX IF NOT EXISTS "encounter_tenant_id_start_at_idx"
    ON "encounter"("tenant_id", "start_at");
CREATE INDEX IF NOT EXISTS "encounter_tenant_id_encounter_type_idx"
    ON "encounter"("tenant_id", "encounter_type");
CREATE INDEX IF NOT EXISTS "encounter_coverage_id_idx"
    ON "encounter"("coverage_id");

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'encounter_visit_id_fkey' AND conrelid = 'public.encounter'::regclass
  ) THEN
    ALTER TABLE "encounter" ADD CONSTRAINT "encounter_visit_id_fkey"
      FOREIGN KEY ("visit_id") REFERENCES "visit"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'encounter_coverage_id_fkey' AND conrelid = 'public.encounter'::regclass
  ) THEN
    ALTER TABLE "encounter" ADD CONSTRAINT "encounter_coverage_id_fkey"
      FOREIGN KEY ("coverage_id") REFERENCES "coverage"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- Encounter replacement flows write case-less child rows before Case creation.
ALTER TABLE "diagnosis" ALTER COLUMN "case_id" DROP NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "uniq_diagnosis_encounter_ordinal"
    ON "diagnosis"("encounter_id", "ordinal");
CREATE INDEX IF NOT EXISTS "diagnosis_tenant_id_case_id_idx"
    ON "diagnosis"("tenant_id", "case_id");
CREATE INDEX IF NOT EXISTS "diagnosis_tenant_id_encounter_id_idx"
    ON "diagnosis"("tenant_id", "encounter_id");

ALTER TABLE "service_line" ALTER COLUMN "case_id" DROP NOT NULL;
ALTER TABLE "service_line" ADD COLUMN IF NOT EXISTS "encounter_id" UUID;
CREATE INDEX IF NOT EXISTS "service_line_tenant_id_encounter_id_idx"
    ON "service_line"("tenant_id", "encounter_id");

DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'service_line_encounter_id_fkey'
      AND conrelid = 'public.service_line'::regclass
  ) THEN
    ALTER TABLE "service_line" ADD CONSTRAINT "service_line_encounter_id_fkey"
      FOREIGN KEY ("encounter_id") REFERENCES "encounter"("id")
      ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- Prisma selects these fields when Encounter details include observations.
ALTER TABLE "activity_observation" ADD COLUMN IF NOT EXISTS "updated_at" TIMESTAMP(3);
ALTER TABLE "activity_observation" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMP(3);

UPDATE "activity_observation"
SET "updated_at" = COALESCE("created_at", CURRENT_TIMESTAMP)
WHERE "updated_at" IS NULL;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM "activity_observation" WHERE "updated_at" IS NULL) THEN
    ALTER TABLE "activity_observation" ALTER COLUMN "updated_at" SET NOT NULL;
  END IF;
END $$;

-- SupportingDocument is included by every Encounter detail read.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public' AND t.typname = 'DocumentKind'
  ) THEN
    CREATE TYPE public."DocumentKind" AS ENUM (
      'REFERRAL_LETTER', 'LAB_REPORT', 'IMAGING', 'CLINICAL_NOTES', 'CONSENT'
    );
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public' AND t.typname = 'DocumentScanStatus'
  ) THEN
    CREATE TYPE public."DocumentScanStatus" AS ENUM ('PENDING_SCAN', 'CLEAN', 'QUARANTINED');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "supporting_document" (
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

CREATE INDEX IF NOT EXISTS "supporting_document_tenant_id_encounter_id_idx"
    ON "supporting_document"("tenant_id", "encounter_id");
CREATE INDEX IF NOT EXISTS "supporting_document_tenant_id_case_id_idx"
    ON "supporting_document"("tenant_id", "case_id");
CREATE INDEX IF NOT EXISTS "supporting_document_tenant_id_scan_status_idx"
    ON "supporting_document"("tenant_id", "scan_status");
CREATE INDEX IF NOT EXISTS "supporting_document_service_line_id_idx"
    ON "supporting_document"("service_line_id");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'supporting_document_tenant_id_fkey' AND conrelid = 'public.supporting_document'::regclass) THEN
    ALTER TABLE "supporting_document" ADD CONSTRAINT "supporting_document_tenant_id_fkey"
      FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'supporting_document_encounter_id_fkey' AND conrelid = 'public.supporting_document'::regclass) THEN
    ALTER TABLE "supporting_document" ADD CONSTRAINT "supporting_document_encounter_id_fkey"
      FOREIGN KEY ("encounter_id") REFERENCES "encounter"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'supporting_document_case_id_fkey' AND conrelid = 'public.supporting_document'::regclass) THEN
    ALTER TABLE "supporting_document" ADD CONSTRAINT "supporting_document_case_id_fkey"
      FOREIGN KEY ("case_id") REFERENCES "case"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'supporting_document_service_line_id_fkey' AND conrelid = 'public.supporting_document'::regclass) THEN
    ALTER TABLE "supporting_document" ADD CONSTRAINT "supporting_document_service_line_id_fkey"
      FOREIGN KEY ("service_line_id") REFERENCES "service_line"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
