-- Run on database "medexa" (same as setup-native-postgres-3-extensions.sql)
--
-- pgvector is NOT bundled with standard Windows PostgreSQL. If this fails:
--   powershell -ExecutionPolicy Bypass -File scripts\install-pgvector-windows.ps1

CREATE EXTENSION IF NOT EXISTS vector;

GRANT ALL ON SCHEMA public TO medexa;
ALTER SCHEMA public OWNER TO medexa;
