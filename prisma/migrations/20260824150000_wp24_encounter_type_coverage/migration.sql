-- WP-24: expand EncounterType + optional coverage_id on encounter.

ALTER TYPE "EncounterType" ADD VALUE IF NOT EXISTS 'Inpatient';
ALTER TYPE "EncounterType" ADD VALUE IF NOT EXISTS 'Emergency';
ALTER TYPE "EncounterType" ADD VALUE IF NOT EXISTS 'DayCase';

ALTER TABLE "encounter" ADD COLUMN IF NOT EXISTS "coverage_id" UUID;

CREATE INDEX IF NOT EXISTS "encounter_tenant_id_encounter_type_idx" ON "encounter"("tenant_id", "encounter_type");
CREATE INDEX IF NOT EXISTS "encounter_coverage_id_idx" ON "encounter"("coverage_id");

DO $$ BEGIN
  ALTER TABLE "encounter" ADD CONSTRAINT "encounter_coverage_id_fkey"
    FOREIGN KEY ("coverage_id") REFERENCES "coverage"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
