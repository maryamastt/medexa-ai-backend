# Native PostgreSQL setup (no Docker) — creates medexa user + database via psql.
# Prompts once for your local "postgres" superuser password.

$ErrorActionPreference = 'Stop'
$Root = Split-Path $PSScriptRoot -Parent
Set-Location $Root

$psql = 'C:\Program Files\PostgreSQL\18\bin\psql.exe'
if (-not (Test-Path $psql)) {
  Write-Host 'psql not found. Expected: C:\Program Files\PostgreSQL\18\bin\psql.exe' -ForegroundColor Red
  exit 1
}

Write-Host '=== Medexa native Postgres setup ===' -ForegroundColor Cyan
Write-Host 'Enter password for PostgreSQL superuser "postgres" (install-time password):' -ForegroundColor Yellow
$secure = Read-Host -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
  $env:PGPASSWORD = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) | Out-Null
}

function Invoke-Psql([string]$Db, [string]$Sql) {
  & $psql -h localhost -p 5432 -U postgres -d $Db -v ON_ERROR_STOP=1 -c $Sql
  if ($LASTEXITCODE -ne 0) { throw "psql failed on: $Sql" }
}

Write-Host 'Creating role medexa (if missing)...' -ForegroundColor Gray
Invoke-Psql 'postgres' @"
DO `$`$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'medexa') THEN
    CREATE ROLE medexa LOGIN PASSWORD 'medexa';
  END IF;
END `$`$;
"@

Write-Host 'Creating database medexa (if missing)...' -ForegroundColor Gray
$dbExists = & $psql -h localhost -p 5432 -U postgres -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = 'medexa';"
if ($dbExists.Trim() -ne '1') {
  Invoke-Psql 'postgres' 'CREATE DATABASE medexa OWNER medexa;'
} else {
  Write-Host 'Database medexa already exists — skipped.' -ForegroundColor DarkGray
}

Write-Host 'Enabling extensions on medexa...' -ForegroundColor Gray
Invoke-Psql 'medexa' 'CREATE EXTENSION IF NOT EXISTS vector;'
Invoke-Psql 'medexa' 'GRANT ALL ON SCHEMA public TO medexa;'

Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue

# Ensure .env uses 5432
$envPath = Join-Path $Root '.env'
if (Test-Path $envPath) {
  $text = Get-Content $envPath -Raw
  $updated = $text -replace 'localhost:5433/medexa', 'localhost:5432/medexa'
  if ($updated -ne $text) {
    Set-Content -Path $envPath -Value $updated -NoNewline
    Write-Host 'Updated .env DATABASE_URL to localhost:5432' -ForegroundColor Green
  }
}

$env:DATABASE_URL = 'postgresql://medexa:medexa@localhost:5432/medexa'
$env:DB_AUTH_MODE = 'password'
Write-Host 'Applying Prisma schema (db:push + migrate)...' -ForegroundColor Yellow
npm.cmd run db:push
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
npm.cmd run db:migrate
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host ''
Write-Host 'Done. pgAdmin connection:' -ForegroundColor Green
Write-Host '  Host localhost | Port 5432 | DB medexa | User medexa | Password medexa' -ForegroundColor White
