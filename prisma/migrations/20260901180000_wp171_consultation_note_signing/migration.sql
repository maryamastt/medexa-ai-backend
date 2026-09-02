-- WP-171: one Case per signed ConsultationNote + signed-note immutability triggers.

CREATE UNIQUE INDEX IF NOT EXISTS "uniq_case_consultation_note_id"
  ON "case"("consultation_note_id");

CREATE OR REPLACE FUNCTION medexa_consultation_note_signed_immutable()
RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'SIGNED' OR OLD.signed_at IS NOT NULL THEN
    RAISE EXCEPTION 'consultation_note is immutable after signature';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_consultation_note_signed_immutable ON "consultation_note";
CREATE TRIGGER trg_consultation_note_signed_immutable
  BEFORE UPDATE ON "consultation_note"
  FOR EACH ROW EXECUTE PROCEDURE medexa_consultation_note_signed_immutable();

CREATE OR REPLACE FUNCTION medexa_note_section_signed_parent_immutable()
RETURNS trigger AS $$
DECLARE
  parent_status text;
  parent_signed_at timestamptz;
BEGIN
  SELECT status, signed_at INTO parent_status, parent_signed_at
  FROM consultation_note
  WHERE id = COALESCE(NEW.note_id, OLD.note_id);

  IF parent_status = 'SIGNED' OR parent_signed_at IS NOT NULL THEN
    RAISE EXCEPTION 'note_section is immutable when parent consultation note is signed';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_note_section_signed_parent_update ON "note_section";
CREATE TRIGGER trg_note_section_signed_parent_update
  BEFORE UPDATE ON "note_section"
  FOR EACH ROW EXECUTE PROCEDURE medexa_note_section_signed_parent_immutable();

DROP TRIGGER IF EXISTS trg_note_section_signed_parent_delete ON "note_section";
CREATE TRIGGER trg_note_section_signed_parent_delete
  BEFORE DELETE ON "note_section"
  FOR EACH ROW EXECUTE PROCEDURE medexa_note_section_signed_parent_immutable();
