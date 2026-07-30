# Frontend wiring — https://ijaza-fe.vercel.app

## Auth (optional locally)

JWT is **off by default** (`AUTH_REQUIRED=False`). Domain endpoints work without a Bearer token.

To enable auth later, set `AUTH_REQUIRED=True` and use:

```http
POST /api/auth/signup/
{
  "full_name": "Clinic Admin",
  "organization": "AST Clinic",
  "email": "admin@clinic.ae",
  "password": "…",
  "role": "admin"
}

POST /api/auth/signin/
{ "email": "admin@clinic.ae", "password": "…" }
→ { "access": "<jwt>", "user": { … } }
```

When auth is enabled, send on every domain call:

```http
Authorization: Bearer <access>
```

```env
NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:8000/api
```

## Nested domain paths

| Step | Path |
|------|------|
| Facility | `POST /organization/{orgId}/facility/` (admin when auth on) |
| Patient | `POST /organization/{orgId}/facility/{facilityId}/patient/` |
| Encounter | `POST /patient/{patientId}/encounter/` |
| Attest | `POST /patient/{patientId}/encounter/{id}/attest/` |
| Claim | `POST …/generate-claim/` (admin when auth on) |

Swagger: http://127.0.0.1:8000/api/docs/  
Admin (all tables by app group): http://127.0.0.1:8000/admin/

Roles apply only when `AUTH_REQUIRED=True`: **admin** full API; **clinician** patient create/get, encounter start, attest, read facilities.

## Postman

Import `postman/Medexa_Phase1_Nested.postman_collection.json` — signup/signin are optional while auth is disabled.
