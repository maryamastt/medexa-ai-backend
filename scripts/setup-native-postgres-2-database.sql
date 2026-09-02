-- Step 2 of 3 — CREATE DATABASE cannot run inside pgAdmin's transaction block.
--
-- OPTION A (easiest): pgAdmin GUI
--   Servers → your server → Databases → right-click → Create → Database…
--   Name: medexa
--   Owner: medexa
--   Save
--
-- OPTION B: pgAdmin Query Tool with Auto Commit ON
--   Query Tool → menu Query → Auto Commit (must be checked ✓)
--   Run ONLY this one line (nothing else in the tab):

CREATE DATABASE medexa OWNER medexa;

-- OPTION C: CMD (replace YOUR_POSTGRES_PASSWORD):
--   set PGPASSWORD=YOUR_POSTGRES_PASSWORD
--   "C:\Program Files\PostgreSQL\18\bin\psql.exe" -h localhost -p 5432 -U postgres -d postgres -c "CREATE DATABASE medexa OWNER medexa;"
