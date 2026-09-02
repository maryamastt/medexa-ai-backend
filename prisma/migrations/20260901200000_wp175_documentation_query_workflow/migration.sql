-- WP-175: Documentation query lifecycle (Open -> Answered -> Closed) and invariants.

ALTER TYPE "QueryStatus" ADD VALUE IF NOT EXISTS 'Answered';

ALTER TABLE documentation_query
  DROP CONSTRAINT IF EXISTS chk_documentation_query_answered_fields;

ALTER TABLE documentation_query
  ADD CONSTRAINT chk_documentation_query_answered_fields
  CHECK (
    status::text <> 'Answered'
    OR (response_note_id IS NOT NULL AND responded_at IS NOT NULL)
  );

ALTER TABLE documentation_query
  DROP CONSTRAINT IF EXISTS chk_documentation_query_closed_fields;

ALTER TABLE documentation_query
  ADD CONSTRAINT chk_documentation_query_closed_fields
  CHECK (
    status::text <> 'Closed'
    OR closed_at IS NOT NULL
  );
