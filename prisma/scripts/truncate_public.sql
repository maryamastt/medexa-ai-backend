-- Wipe all rows in public schema; keep tables/columns.
-- Leaves _prisma_migrations intact.
-- Usage (from backend/):
--   npx prisma db execute --file prisma/scripts/truncate_public.sql

DO $do$
DECLARE
  stmt text;
BEGIN
  SELECT 'TRUNCATE TABLE ' ||
         string_agg(format('%I.%I', schemaname, tablename), ', ') ||
         ' RESTART IDENTITY CASCADE'
    INTO stmt
  FROM pg_tables
  WHERE schemaname = 'public'
    AND tablename <> '_prisma_migrations';

  IF stmt IS NOT NULL THEN
    EXECUTE stmt;
  END IF;
END
$do$;
