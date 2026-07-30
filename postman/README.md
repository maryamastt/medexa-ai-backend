# Postman + Swagger — Phase 1 nested API

## Swagger UI
1. `python manage.py runserver`
2. Open http://127.0.0.1:8000/api/docs/
3. Use **Authorize** → Bearer JWT (optional while `AUTH_REQUIRED=false`)

## Import into Postman (recommended)

### Option A — OpenAPI (full surface, always in sync)
1. Postman → **Import** → **Link**
2. URL: `http://127.0.0.1:8000/api/schema/`
3. Or import the checked-in file `openapi-schema.yml` from the repo root

### Option B — Demo collection (happy path)
1. Import `postman/Medexa_Phase1_Nested.postman_collection.json`
2. Run requests **1 → 8** in order (variables auto-fill)

## Nested path cheat sheet

```
POST /api/organization/
POST /api/organization/{orgId}/facility/
POST /api/organization/{orgId}/facility/{facilityId}/patient/
POST /api/patient/{patientId}/encounter/
POST /api/patient/{patientId}/encounter/{id}/attest/
POST /api/patient/{patientId}/encounter/{id}/generate-claim/
POST /api/claim/{claimId}/eligibility/run/
POST /api/claim/{claimId}/preauth/run/
GET  /api/me/
```

Trailing slashes are required (Django `APPEND_SLASH`).
