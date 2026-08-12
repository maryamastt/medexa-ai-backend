-- Phase 0 corrective migration
-- LLD §3.9.3 p74 — resubmission Resubmission element (BRVR ECL-VR-060)

ALTER TABLE resubmission
  ADD COLUMN IF NOT EXISTS resubmission_type text NULL,
  ADD COLUMN IF NOT EXISTS comment text NULL,
  ADD COLUMN IF NOT EXISTS attachment_s3_key text NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_resubmission_type'
  ) THEN
    ALTER TABLE resubmission
      ADD CONSTRAINT chk_resubmission_type
      CHECK (
        resubmission_type IS NULL
        OR resubmission_type IN ('Correction', 'InternalComplaint')
      );
  END IF;
END $$;

COMMENT ON COLUMN resubmission.resubmission_type IS
  'LLD §3.9.3 Resubmission.Type: Correction | InternalComplaint';
COMMENT ON COLUMN resubmission.comment IS
  'LLD §3.9.3 Resubmission.Comment (required on corrected lodging at API layer)';
COMMENT ON COLUMN resubmission.attachment_s3_key IS
  'LLD §3.9.3 Resubmission.Attachment — encrypted object key';
