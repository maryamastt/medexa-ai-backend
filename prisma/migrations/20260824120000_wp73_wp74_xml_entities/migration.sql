-- WP-73 / WP-74: Patient, Encounter, ActivityObservation for Claim.Submission XML.

CREATE TYPE "EncounterType" AS ENUM ('Outpatient');

CREATE TABLE "patient" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "mrn" TEXT NOT NULL,
    "emirates_id" TEXT,
    "full_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "patient_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "encounter" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "patient_id" UUID,
    "facility_id" TEXT NOT NULL DEFAULT '',
    "encounter_type" "EncounterType" NOT NULL DEFAULT 'Outpatient',
    "start_at" TIMESTAMP(3) NOT NULL,
    "end_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "encounter_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "activity_observation" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "service_line_id" UUID NOT NULL,
    "obs_type" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "value" TEXT,
    "value_type" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "activity_observation_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "case" ADD COLUMN "patient_id" UUID;
ALTER TABLE "case" ADD COLUMN "encounter_id" UUID;

CREATE INDEX "patient_tenant_id_mrn_idx" ON "patient"("tenant_id", "mrn");
CREATE INDEX "encounter_tenant_id_idx" ON "encounter"("tenant_id");
CREATE INDEX "activity_observation_tenant_id_service_line_id_idx" ON "activity_observation"("tenant_id", "service_line_id");

ALTER TABLE "patient" ADD CONSTRAINT "patient_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "encounter" ADD CONSTRAINT "encounter_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "encounter" ADD CONSTRAINT "encounter_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "activity_observation" ADD CONSTRAINT "activity_observation_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "activity_observation" ADD CONSTRAINT "activity_observation_service_line_id_fkey" FOREIGN KEY ("service_line_id") REFERENCES "service_line"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "case" ADD CONSTRAINT "case_patient_id_fkey" FOREIGN KEY ("patient_id") REFERENCES "patient"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "case" ADD CONSTRAINT "case_encounter_id_fkey" FOREIGN KEY ("encounter_id") REFERENCES "encounter"("id") ON DELETE SET NULL ON UPDATE CASCADE;
