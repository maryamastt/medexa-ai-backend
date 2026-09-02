@echo off
REM Apply Medexa schema to native PostgreSQL on localhost:5432 (no Docker).
REM db:push/db:migrate npm scripts use run-with-local-db.js (port 5433) — bypass for native PG.
cd /d "%~dp0.."
set DATABASE_URL=postgresql://medexa:medexa@localhost:5432/medexa
set DB_AUTH_MODE=password
echo Using DATABASE_URL=%DATABASE_URL%
call npx prisma db push --accept-data-loss
if errorlevel 1 exit /b 1
call npm.cmd run migration:run
if errorlevel 1 exit /b 1
echo Done. Refresh tables in pgAdmin under medexa - public - Tables.
pause
