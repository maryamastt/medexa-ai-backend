-- Step 1 of 3 — run on database "postgres" in pgAdmin Query Tool (Execute once).
-- Safe to re-run: skips if role already exists.

DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'medexa') THEN
    CREATE ROLE medexa LOGIN PASSWORD 'medexa';
  END IF;
END
$$;
