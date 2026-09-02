-- WP-171 DOD: clinician DHA licence on AppUser + signed legal ServiceOrder field freeze.

ALTER TABLE "app_user" ADD COLUMN IF NOT EXISTS "dha_licence_id" VARCHAR(32);

CREATE OR REPLACE FUNCTION medexa_service_order_signed_parent_legal_immutable()
RETURNS trigger AS $$
DECLARE
  parent_signed boolean;
BEGIN
  IF OLD.note_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT (status = 'SIGNED' OR signed_at IS NOT NULL)
  INTO parent_signed
  FROM consultation_note
  WHERE id = OLD.note_id;

  IF parent_signed AND (
    NEW.code IS DISTINCT FROM OLD.code OR
    NEW.started_at IS DISTINCT FROM OLD.started_at OR
    NEW.ended_at IS DISTINCT FROM OLD.ended_at OR
    NEW.units IS DISTINCT FROM OLD.units OR
    NEW.performed_at IS DISTINCT FROM OLD.performed_at
  ) THEN
    RAISE EXCEPTION 'service_order legal fields are immutable after consultation note signature';
  END IF;

  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_service_order_signed_parent_legal_update ON "service_order";
CREATE TRIGGER trg_service_order_signed_parent_legal_update
  BEFORE UPDATE ON "service_order"
  FOR EACH ROW EXECUTE PROCEDURE medexa_service_order_signed_parent_legal_immutable();
