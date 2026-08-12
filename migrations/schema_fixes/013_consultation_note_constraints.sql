-- Phase 0 corrective migration
-- LLD §3.3.18 pp61–62 — consultation_note uniqueness, CHECKs, signed immutability

CREATE UNIQUE INDEX IF NOT EXISTS uniq_consultation_note_one_per_encounter
  ON consultation_note (encounter_id)
  WHERE note_kind = 'Consultation' AND deleted_at IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_consultation_note_signed') THEN
    ALTER TABLE consultation_note ADD CONSTRAINT chk_consultation_note_signed
      CHECK (
        status <> 'Signed'
        OR (signed_at IS NOT NULL AND signed_by IS NOT NULL AND content_hash IS NOT NULL)
      );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_consultation_note_addendum') THEN
    ALTER TABLE consultation_note ADD CONSTRAINT chk_consultation_note_addendum
      CHECK (note_kind <> 'Addendum' OR parent_note_id IS NOT NULL);
  END IF;
END $$;

CREATE OR REPLACE FUNCTION trg_consultation_note_reject_signed_update()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status = 'Signed' THEN
    RAISE EXCEPTION 'consultation_note is immutable once Signed (LLD §3.3.18)';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS consultation_note_reject_signed_update ON consultation_note;
CREATE TRIGGER consultation_note_reject_signed_update
  BEFORE UPDATE ON consultation_note
  FOR EACH ROW
  EXECUTE FUNCTION trg_consultation_note_reject_signed_update();

CREATE INDEX IF NOT EXISTS idx_consultation_note_tenant_visit
  ON consultation_note (tenant_id, visit_id);
CREATE INDEX IF NOT EXISTS idx_consultation_note_parent
  ON consultation_note (parent_note_id);
