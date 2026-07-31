# Ambient Listening (Aliza) — foundation snapshot

This folder contains Aliza’s ambient-listening foundation backend (encounter →
audio → transcript → clinical facts → coding pipeline with mock AI).

## Important — not wired into Medexa yet

Medexa already has shared domain models under `apps/encounters/` and
`apps/audit/` (PostgreSQL tables like `encounters`, `clinical_facts`,
`proposed_codes`, `attested_codes`, `audit_events`).

**This package is intentionally NOT added to `config/settings.py`
`INSTALLED_APPS`.** Wiring it in as-is would collide with those models/tables.

Next integration step (on branch `aliza`): map these features onto the shared
Medexa schema (display codes, audio segments, transcript segments, list
envelopes, etc.) instead of running a second parallel Encounter model.

## Run standalone (local only)

```bash
cd ambient_listening
pip install -r requirements.txt
python manage.py migrate
python manage.py runserver
```

Uses its own SQLite when run from this folder. Do not point this standalone
app at the shared team PostgreSQL database.
