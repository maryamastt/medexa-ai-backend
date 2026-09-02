# Install pgvector on native PostgreSQL 18 (Windows).
# Standard PostgreSQL installer does NOT include pgvector.
#
# Run as Administrator:
#   powershell -ExecutionPolicy Bypass -File scripts\install-pgvector-windows.ps1

#Requires -RunAsAdministrator

$ErrorActionPreference = 'Stop'

$PgRoot = 'C:\Program Files\PostgreSQL\18'
$ServiceName = 'postgresql-x64-18'
$ZipUrl = 'https://github.com/andreiramani/pgvector_pgsql_windows/releases/download/0.8.6_18/vector.v0.8.6-pg18.zip'
$ZipPath = Join-Path $env:TEMP 'vector.v0.8.6-pg18.zip'
$ExtractRoot = Join-Path $env:TEMP 'pgvector-pg18-install'

if (-not (Test-Path $PgRoot)) {
  Write-Host "PostgreSQL not found at $PgRoot. Edit PgRoot in this script if installed elsewhere." -ForegroundColor Red
  exit 1
}

if (Test-Path (Join-Path $PgRoot 'share\extension\vector.control')) {
  Write-Host 'pgvector already installed (vector.control exists).' -ForegroundColor Green
} else {
  Write-Host 'Downloading pgvector v0.8.6 for PostgreSQL 18...' -ForegroundColor Cyan
  Invoke-WebRequest -Uri $ZipUrl -OutFile $ZipPath -UseBasicParsing

  if (Test-Path $ExtractRoot) { Remove-Item $ExtractRoot -Recurse -Force }
  Expand-Archive -Path $ZipPath -DestinationPath $ExtractRoot -Force

  $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
  if ($svc -and $svc.Status -eq 'Running') {
    Write-Host "Stopping $ServiceName..." -ForegroundColor Yellow
    Stop-Service -Name $ServiceName -Force
    $stopped = $true
  } else {
    $stopped = $false
  }

  foreach ($dir in @('include', 'lib', 'share')) {
    $src = Join-Path $ExtractRoot $dir
    $dst = Join-Path $PgRoot $dir
    if (-not (Test-Path $src)) { throw "Missing folder in zip: $dir" }
    Write-Host "Copying $dir -> $dst" -ForegroundColor Gray
    Copy-Item -Path (Join-Path $src '*') -Destination $dst -Recurse -Force
  }

  if ($stopped) {
    Write-Host "Starting $ServiceName..." -ForegroundColor Yellow
    Start-Service -Name $ServiceName
  }

  Write-Host 'pgvector files installed.' -ForegroundColor Green
}

$psql = Join-Path $PgRoot 'bin\psql.exe'
$createExtSql = 'CREATE EXTENSION IF NOT EXISTS vector;'
$checkExtSql = "SELECT extname, extversion FROM pg_extension WHERE extname = 'vector';"

Write-Host 'Enabling extension on database medexa...' -ForegroundColor Cyan
& $psql -h localhost -p 5432 -U postgres -d medexa -c $createExtSql
if ($LASTEXITCODE -ne 0) {
  Write-Host 'If auth failed, run in pgAdmin on database medexa:' -ForegroundColor Yellow
  Write-Host '  CREATE EXTENSION IF NOT EXISTS vector;' -ForegroundColor White
  exit $LASTEXITCODE
}

& $psql -h localhost -p 5432 -U postgres -d medexa -c $checkExtSql
Write-Host 'Done.' -ForegroundColor Green
