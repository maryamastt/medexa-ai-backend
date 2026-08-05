# Postman + Swagger — Medexa API

## Swagger UI
1. `python manage.py runserver`
2. Open http://127.0.0.1:8000/api/docs/
3. Use **Authorize** → Bearer JWT (optional while `AUTH_REQUIRED=false`)

Prefer the **live** schema from the running server (`GET /api/schema/`) over the checked-in YAML when they differ.

## Import into Postman

### Option A — Live OpenAPI (recommended)
1. Postman → **Import** → **Link**
2. URL: `http://127.0.0.1:8000/api/schema/`

### Option B — Demo collections
| Collection | Use |
|---|---|
| `Medexa_Patient_Encounter_Demo.postman_collection.json` | **Live flat** patient → encounter → propose-codes → attest |
| `Medexa_Phase1_Nested.postman_collection.json` | Historical nested paths (many **not mounted**) |
| `Ambient-Listening-API-Copy.postman_collection.json` | Ambient pipeline under `/api/ambient/` |

## Live flat routes (mounted)

```
POST /api/organizations/
POST /api/facilities/
POST /api/patients/
POST /api/encounters/
GET  /api/encounters/{id}/
POST /api/encounters/{id}/propose-codes/   # ALP-64
POST /api/encounters/{id}/attestation/     # confirm/edit/reject → claim (canonical)
POST /api/encounters/{id}/attest/          # alias for /attestation/
POST /api/claims/generate-from-encounter/
```

Attestation preferred body (`items[]`):

```json
{
  "items": [
    { "proposed_code_id": 1, "status": "accepted" },
    { "proposed_code_id": 2, "status": "modified", "code": "97112", "description": "Edited" },
    { "proposed_code_id": 3, "status": "rejected" }
  ],
  "generate_claim": true,
  "fire_eligibility": true
}
```

Requires ≥1 confirmed ICD10 and ≥1 confirmed CPT. Legacy `accept_all` / `code_ids` still works.

`baseUrl` for flat demos: `http://127.0.0.1:8000/api`

## Nested paths (documented, partially not mounted)

```
POST /api/patient/{patientId}/encounter/
POST /api/patient/{patientId}/encounter/{id}/propose-codes/   # NOT MOUNTED — use flat route
POST /api/patient/{patientId}/encounter/{id}/attest/
POST /api/patient/{patientId}/encounter/{id}/generate-claim/
```

Trailing slashes are required (Django `APPEND_SLASH`).
