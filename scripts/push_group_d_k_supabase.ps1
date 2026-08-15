# Push Group D schema + Group K baseline rules to Supabase.
# Run from repo root:  pre auth agent\
#
# Prerequisites:
#   1. Working Python venv with: pip install -r requirements.txt
#   2. .env with DATABASE_URL + MIGRATOR_DATABASE_URL (postgresql://...sslmode=require)
#      Use DIRECT host db.<ref>.supabase.co:5432 for migrate (not http://, not port 6543).
#
# Steps:

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot\..

if (-not (Test-Path .\.venv\Scripts\Activate.ps1)) {
  Write-Host "Create venv first:  py -3.12 -m venv .venv"
  exit 1
}

.\.venv\Scripts\Activate.ps1

Write-Host "== makemigrations (canonical / rules if needed) =="
python manage.py makemigrations canonical rules --check 2>$null
python manage.py makemigrations canonical

Write-Host "== migrate all apps to Supabase =="
python manage.py migrate

Write-Host "== Group K: seed baseline rules =="
python manage.py seed_baseline_rules --dry-run
python manage.py seed_baseline_rules

Write-Host "== optional: terminology dictionaries (Group D WP-41 bindings) =="
Write-Host "python manage.py seed_dictionaries   # run when you have dict fixtures"

Write-Host "Done. Teammates only need the same DATABASE_URL — they do not re-seed."
