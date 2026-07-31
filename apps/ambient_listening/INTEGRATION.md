# Ambient Listening — Medexa shared Encounter / AuditEvent only

- Models: `apps.encounters.Encounter`, `apps.audit.AuditEvent`
- APIs: `/api/ambient/encounters/`, `/api/ambient/audit-logs/`, plus audio/transcripts/facts/coding
- Helpers: `apps.ambient_listening.services`

No separate ambient encounters/audit apps.

## Create encounter

```json
{
  "organization": 1,
  "facility": 1,
  "patient": 1,
  "clinician": 1,
  "encounter_date": "2026-07-31T12:00:00Z",
  "primary_language_hint": "en",
  "care_setting": "outpatient"
}
```
