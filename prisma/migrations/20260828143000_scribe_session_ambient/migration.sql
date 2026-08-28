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

-- AlterTable
ALTER TABLE "consultation_note"
ADD COLUMN "scribe_session_id" UUID;

-- CreateIndex
CREATE INDEX "scribe_session_tenant_id_encounter_id_idx"
ON "scribe_session"("tenant_id", "encounter_id");

-- CreateIndex
CREATE INDEX "scribe_session_tenant_id_status_idx"
ON "scribe_session"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "scribe_session_patient_id_idx"
ON "scribe_session"("patient_id");

-- CreateIndex
CREATE INDEX "consultation_note_scribe_session_id_idx"
ON "consultation_note"("scribe_session_id");

-- AddForeignKey
ALTER TABLE "scribe_session"
ADD CONSTRAINT "scribe_session_tenant_id_fkey"
FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scribe_session"
ADD CONSTRAINT "scribe_session_encounter_id_fkey"
FOREIGN KEY ("encounter_id") REFERENCES "encounter"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "scribe_session"
ADD CONSTRAINT "scribe_session_patient_id_fkey"
FOREIGN KEY ("patient_id") REFERENCES "patient"("id")
ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "consultation_note"
ADD CONSTRAINT "consultation_note_scribe_session_id_fkey"
FOREIGN KEY ("scribe_session_id") REFERENCES "scribe_session"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

-- EnableRowLevelSecurity
ALTER TABLE "scribe_session" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "scribe_session" FORCE ROW LEVEL SECURITY;

CREATE POLICY "tenant_isolation" ON "scribe_session"
  AS PERMISSIVE
  FOR ALL
  TO public
  USING (tenant_id = (current_setting('app.tenant_id'::text, true))::uuid)
  WITH CHECK (tenant_id = (current_setting('app.tenant_id'::text, true))::uuid);
