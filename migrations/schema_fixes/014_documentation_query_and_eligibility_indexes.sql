-- Phase 0 corrective migration
-- LLD §3.3.18 p64 — documentation_query CHECKs/indexes
-- LLD §3.3.18 eligibility amendment — index visit_id

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_documentation_query_answered') THEN
    ALTER TABLE documentation_query ADD CONSTRAINT chk_documentation_query_answered
      CHECK (status <> 'Answered' OR response_note_id IS NOT NULL);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_documentation_query_open
  ON documentation_query (tenant_id, case_id)
  WHERE status <> 'Closed';

CREATE INDEX IF NOT EXISTS idx_eligibility_check_tenant_visit
  ON eligibility_check (tenant_id, visit_id);
