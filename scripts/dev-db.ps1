# Local PostgreSQL for all developers — Docker only, no AWS DB credentials.
# Aurora IAM stays on ECS; laptops use password mode + localhost Postgres.

$ErrorActionPreference = 'Stop'
$Root = Split-Path $PSScriptRoot -Parent
Set-Location $Root

Write-Host 'Medexa local database setup (Option 1 — no AWS creds for DB)' -ForegroundColor Cyan
Write-Host ''

if (-not (Test-Path '.env')) {
  Copy-Item '.env.example' '.env'
  Write-Host 'Created .env from .env.example' -ForegroundColor Green
}

$envContent = Get-Content '.env' -Raw
if ($envContent -match '(?m)^\s*DB_AUTH_MODE\s*=\s*iam\s*$') {
  Write-Host 'Your .env uses DB_AUTH_MODE=iam. Prisma Studio and local Nest need password mode.' -ForegroundColor Red
  Write-Host 'Set DB_AUTH_MODE=password and DATABASE_URL=postgresql://medexa:medexa@localhost:5433/medexa' -ForegroundColor Yellow
  exit 1
}

Write-Host 'Starting Postgres + Redis (Docker)...' -ForegroundColor Yellow
npm run db:up
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host 'Waiting for Postgres...' -ForegroundColor Yellow
node scripts/wait-for-postgres.js
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host 'Applying Prisma schema...' -ForegroundColor Yellow
npm run db:push
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host 'Running TypeORM migrations...' -ForegroundColor Yellow
npm run db:migrate
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Host ''
Write-Host 'Local DB ready.' -ForegroundColor Green
Write-Host '  npm run dev          — start API'
Write-Host '  npm run db:studio    — Prisma Studio'
Write-Host '  npm run db:seed      — optional seed data'
