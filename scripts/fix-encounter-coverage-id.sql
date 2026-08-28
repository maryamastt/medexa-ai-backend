ALTER TABLE "encounter" ADD COLUMN IF NOT EXISTS "coverage_id" UUID;
CREATE INDEX IF NOT EXISTS "encounter_coverage_id_idx" ON "encounter"("coverage_id");
