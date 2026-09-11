-- Convert existing flat strings to structured JSONB.
UPDATE "appeal" 
SET "appeal_draft" = json_build_object(
  'intro', "appeal_draft", 
  'closing', '', 
  'rebuttals', '[]'::json, 
  'missingEvidence', '[]'::json
)::text
WHERE "appeal_draft" IS NOT NULL AND jsonb_typeof("appeal_draft"::jsonb) = 'string'
  -- Avoid throwing an error if it's already a valid json object
  -- In case some rows are valid jsonb, ignore them
  AND NOT ("appeal_draft" LIKE '{%');

-- Safely alter the column type to JSONB
ALTER TABLE "appeal" ALTER COLUMN "appeal_draft" TYPE jsonb USING "appeal_draft"::jsonb;
