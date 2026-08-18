<<<<<<< Updated upstream
# Postman + Swagger — Medexa API
=======
# Import into the Postman app
>>>>>>> Stashed changes

## 1. Start the API

<<<<<<< Updated upstream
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
POST /api/encounters/{id}/attest/
POST /api/claims/generate-from-encounter/
```

`baseUrl` for flat demos: `http://127.0.0.1:8000/api`

## Nested paths (documented, partially not mounted)

```
POST /api/patient/{patientId}/encounter/
POST /api/patient/{patientId}/encounter/{id}/propose-codes/   # NOT MOUNTED — use flat route
POST /api/patient/{patientId}/encounter/{id}/attest/
POST /api/patient/{patientId}/encounter/{id}/generate-claim/
=======
```powershell
cd c:\medexa-main\backend
py -3.12 manage.py seed_ijaza_mock
py -3.12 manage.py runserver
>>>>>>> Stashed changes
```

In Django admin (`http://127.0.0.1:8000/admin/`), add **Prior auth policies** for your claim CPT codes (`not_required`, `enable_to_determine`, or `required`).

## 2. Import files in Postman

1. Open **Postman**
2. **Import** → **Upload Files**
3. Select both:
   - `postman/Medexa_Preauth.postman_collection.json`
   - `postman/Medexa_Local.postman_environment.json`
4. Top-right: select environment **Medexa Local**

## 3. Set variables

1. Run folder **1 Setup** → **GET Claims**
2. Copy a claim `id` → collection/env variable `claimId`
3. Copy that claim’s `organization` → `orgId`

(Other ids like `preauthId` / `submissionId` / `decisionId` auto-save from test scripts when those requests succeed.)

## 4. Click through folders in order

| Folder | What it tests |
|--------|----------------|
| 1 Setup | Data exists |
| 2 Rules | Publish Medexa/regulatory rules + missing docs |
| 3 Claim | Move claim to `ready_for_preauth` |
| 4 Visit Eligibility | Optional canonical `/v1/visits/{visitId}/eligibility` run |
| 5 Preauth | **Main agent** — policy, rules, docs, likelihood, citations |
| 6 Inbox | Work queue + SLA sort |
| 7 Human review | Accept / override |
| 8 Auth submit | Stub submit + status PATCH |
| 9 Submission | Sim DHPO ACK (`DHPO-SIM-…`) |
| 10 Spot checks | Runs + final claim status |

No Auth header needed while `AUTH_REQUIRED=False`. Human review uses a local `system@medexa.local` reviewer automatically when you are not logged in.

**POST human-review body** (use a decision id from folder 7 GET):

```json
{
  "agent_decision": 3,
  "decision": "accept",
  "comments": "ok"
}
```

Prefer a **preauth** decision (`pre_auth_not_required` / `needs_review`), not an eligibility `eligible` row, when testing the preauth accept path.
