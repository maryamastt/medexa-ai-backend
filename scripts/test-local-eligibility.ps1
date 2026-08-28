# Local-only Eligibility E2E smoke (no credentials committed).
# Auth from environment: MEDEXA_USER_SUB, MEDEXA_TENANT_ID
param(
  [string]$ApiBase = $(if ($env:MEDEXA_API_BASE) { $env:MEDEXA_API_BASE } else { 'http://127.0.0.1:3000/api/v1' }),
  [string]$UserSub = $(if ($env:MEDEXA_USER_SUB) { $env:MEDEXA_USER_SUB } else { 'eligibility-qa-reviewer' }),
  [string]$TenantId = $(if ($env:MEDEXA_TENANT_ID) { $env:MEDEXA_TENANT_ID } else { '0ba0e864-a355-4ee1-8542-1c7f2f3ca492' })
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path $PSScriptRoot -Parent
$Runner = Join-Path $Root 'scripts/run-local-eligibility-e2e.js'

Write-Host 'Medexa local Eligibility smoke' -ForegroundColor Cyan
Write-Host "API: $ApiBase"
Write-Host "Tenant: $TenantId"
Write-Host "User sub: $UserSub"
Write-Host ''

if (-not (Test-Path $Runner)) {
  Write-Error "Runner not found: $Runner"
}

$env:MEDEXA_API_BASE = $ApiBase
$env:MEDEXA_USER_SUB = $UserSub
$env:MEDEXA_TENANT_ID = $TenantId

Push-Location $Root
try {
  node $Runner
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  Write-Host ''
  Write-Host 'Smoke runner completed. Review JSON output for wp168.v1NotV2 and wp168.e1NotE2.' -ForegroundColor Green
}
finally {
  Pop-Location
}
