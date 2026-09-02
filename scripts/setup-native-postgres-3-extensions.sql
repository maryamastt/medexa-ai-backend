-- Step 3 of 3 — run on database "medexa" (not postgres) in Query Tool.
--
-- pgvector is NOT bundled with the standard Windows PostgreSQL installer.
-- If CREATE EXTENSION vector fails, run as Administrator:
--   powershell -ExecutionPolicy Bypass -File scripts\install-pgvector-windows.ps1
-- Then re-run this script (or just the CREATE EXTENSION line).

CREATE EXTENSION IF NOT EXISTS vector;

GRANT ALL ON SCHEMA public TO medexa;
ALTER SCHEMA public OWNER TO medexa;
