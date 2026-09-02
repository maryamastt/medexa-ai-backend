-- WP-175 DOD: submitted documentation-query addendum immutability.

CREATE OR REPLACE FUNCTION medexa_addendum_submitted_immutable()
RETURNS trigger AS $$
BEGIN
  IF OLD.note_kind = 'ADDENDUM' AND OLD.status = 'SUBMITTED' THEN
    RAISE EXCEPTION 'addendum consultation_note is immutable after submission';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_addendum_submitted_immutable ON "consultation_note";
CREATE TRIGGER trg_addendum_submitted_immutable
  BEFORE UPDATE ON "consultation_note"
  FOR EACH ROW EXECUTE PROCEDURE medexa_addendum_submitted_immutable();

CREATE OR REPLACE FUNCTION medexa_note_section_addendum_submitted_immutable()
RETURNS trigger AS $$
DECLARE
  parent_kind text;
  parent_status text;
BEGIN
  SELECT note_kind, status INTO parent_kind, parent_status
  FROM consultation_note
  WHERE id = COALESCE(NEW.note_id, OLD.note_id);

  IF parent_kind = 'ADDENDUM' AND parent_status = 'SUBMITTED' THEN
    RAISE EXCEPTION 'note_section is immutable when parent addendum is submitted';
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_note_section_addendum_submitted_update ON "note_section";
CREATE TRIGGER trg_note_section_addendum_submitted_update
  BEFORE UPDATE ON "note_section"
  FOR EACH ROW EXECUTE PROCEDURE medexa_note_section_addendum_submitted_immutable();

DROP TRIGGER IF EXISTS trg_note_section_addendum_submitted_delete ON "note_section";
CREATE TRIGGER trg_note_section_addendum_submitted_delete
  BEFORE DELETE ON "note_section"
  FOR EACH ROW EXECUTE PROCEDURE medexa_note_section_addendum_submitted_immutable();
