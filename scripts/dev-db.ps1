# Local PostgreSQL setup — no Docker required.
# PostgreSQL 18 is already installed and running on this machine.

$ErrorActionPreference = 'Stop'
$PgBin = 'C:\Program Files\PostgreSQL\18\bin'
$Root = Split-Path $PSScriptRoot -Parent

Write-Host 'Medexa local DB — no Docker needed' -ForegroundColor Cyan
Write-Host ''
Write-Host 'PostgreSQL 18 is installed locally. Create the medexa user/db, then migrate:'
Write-Host ''
Write-Host "  & '$PgBin\psql.exe' -U postgres -h localhost -f '$Root\scripts\setup-local-db.sql'"
Write-Host "  cd '$Root'"
Write-Host '  npm run prisma:migrate'
Write-Host ''
Write-Host 'Use npm run (not npx) — PowerShell may block npx.ps1.' -ForegroundColor Yellow

if (-not (Test-Path "$PgBin\psql.exe")) {
  Write-Host "psql not found at $PgBin" -ForegroundColor Red
  exit 1
}

Write-Host 'Running setup-local-db.sql (postgres password required)...' -ForegroundColor Yellow
& "$PgBin\psql.exe" -U postgres -h localhost -f "$Root\scripts\setup-local-db.sql"
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Set-Location $Root
npm run prisma:migrate
