---
title: Medexa Billing Engine
emoji: 🏥
colorFrom: blue
colorTo: indigo
sdk: docker
app_port: 7860
pinned: false
license: other
short_description: Medexa RCM Django API (reconciliation + agents)
startup_duration_timeout: 1h
---

#We are Testiing
# Medexa AI Backend

Backend services for Medexa AI. The current implementation provides a minimal
Django REST Framework foundation and the first modular agent: a deterministic
Eligibility Agent mock API for Swagger, Postman, frontend integration, and
workflow review.

The mock uses synthetic request data and does **not** connect to DHPO,
eClaimLink, or a production payer. Do not submit real patient data.

## Current Eligibility Agent scope

`POST /api/v1/eligibility/check/` performs four checks through a replaceable
payer adapter:

1. Active insurance membership.
2. Coverage active on the date of service.
3. Procedure category covered by the plan.
4. Exact full name, Emirates ID, policy number, and date-of-birth matching.

It returns one normalized decision contract for successful, failed, review, and
retryable outcomes. It also stores PHI-minimized `AgentDecision` and append-only
`AuditEvent` records.

The repository does not yet contain central `Claim` or `Encounter` modules.
Their IDs are therefore preserved as indexed external string references. The
eligibility service does not create competing claims-domain models.
Because the request contract does not supply a prior claim status,
`AuditEvent.previous_status` is recorded as `UNKNOWN` until the central Claim
module can provide the authoritative state.

## Local setup (Windows PowerShell)

```powershell
cd C:\Users\DELL\medexa-ai-backend

py -m venv .venv

Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass

.\.venv\Scripts\Activate.ps1

python -m pip install --upgrade pip

pip install -r requirements.txt

Copy-Item .env.example .env

python manage.py migrate

python manage.py check

python manage.py test

python manage.py runserver
```

Open Swagger at `http://127.0.0.1:8000/api/docs/`. Swagger's **Try it out**
feature can call the local API directly.

SQLite is configured only for local development. `db.sqlite3`, `.env`, virtual
environments, caches, and IDE artifacts are ignored by Git.

## Environment

`.env.example` documents the local settings:

| Variable | Purpose |
| --- | --- |
| `DJANGO_DEBUG` | Enables local Django debug behavior. |
| `DJANGO_SECRET_KEY` | Local Django signing secret; replace it outside local use. |
| `DJANGO_ALLOWED_HOSTS` | Comma-separated permitted hostnames. |
| `CORS_ALLOWED_ORIGINS` | Comma-separated local frontend origins. |
| `TIME_ZONE` | Django application time zone. |

Never commit a real `.env` file, payer credentials, certificates, private keys,
tokens, or patient data.

## Endpoints

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/health/` | Service health check. |
| `GET` | `/api/schema/` | OpenAPI schema. |
| `GET` | `/api/docs/` | Interactive Swagger UI. |
| `GET` | `/api/v1/eligibility/mock-scenarios/` | Supported synthetic outcomes. |
| `POST` | `/api/v1/eligibility/check/` | Run all four eligibility checks. |
| `GET` | `/api/v1/eligibility/audit-events/?claim_id=CLM-1001` | Query sanitized eligibility audit events. |

These endpoints are intentionally unauthenticated for local mock review. Add the
repository's eventual authentication and role permissions before production
deployment.

## Eligible request

`mock_scenario` is optional and defaults to `eligible`.

```json
{
  "claim_id": "CLM-1001",
  "encounter_id": "ENC-1001",
  "patient": {
    "full_name": "Aisha Khan",
    "emirates_id": "784-1990-1234567-1",
    "date_of_birth": "1990-05-14"
  },
  "insurance": {
    "payer_id": "DAMAN",
    "member_id": "MEMBER-ELIGIBLE",
    "policy_number": "POL-ELIGIBLE-001"
  },
  "service": {
    "date_of_service": "2026-07-30",
    "procedure_category": "OUTPATIENT_CONSULTATION"
  },
  "mock_scenario": "eligible"
}
```

## Eligible response

Generated UUIDs and timestamps vary per request.

```json
{
  "request_id": "123e4567-e89b-12d3-a456-426614174000",
  "claim_id": "CLM-1001",
  "encounter_id": "ENC-1001",
  "eligibility_decision": "ELIGIBLE",
  "claim_status": "READY_FOR_PREAUTH",
  "checks": [
    {
      "name": "insurance_membership",
      "status": "PASS",
      "rule_code": "ACTIVE_MEMBER",
      "details": {
        "membership_active": true
      }
    },
    {
      "name": "active_coverage",
      "status": "PASS",
      "rule_code": "COVERAGE_ACTIVE_ON_SERVICE_DATE",
      "details": {
        "effective_from": "2026-01-01",
        "effective_to": "2026-12-31"
      }
    },
    {
      "name": "procedure_coverage",
      "status": "PASS",
      "rule_code": "PROCEDURE_CATEGORY_COVERED",
      "details": {
        "benefit_details": {
          "plan_name": "Medexa Synthetic Gold",
          "covered": true,
          "coverage_percentage": 80,
          "copay_amount": 50,
          "currency": "AED"
        }
      }
    },
    {
      "name": "demographic_policy_match",
      "status": "PASS",
      "rule_code": "PATIENT_POLICY_MATCH",
      "details": {
        "mismatched_fields": []
      }
    }
  ],
  "payer_reference_id": "MOCK-PAYER-123E4567",
  "failure_reasons": [],
  "requires_human_review": false,
  "next_action": "TRIGGER_PREAUTH",
  "retry": null,
  "processed_at": "2026-07-30T12:00:00Z"
}
```

## Decision and state transitions

| Outcome | Decision | Claim status | Human review | Next action | HTTP |
| --- | --- | --- | --- | --- | --- |
| All four checks pass | `ELIGIBLE` | `READY_FOR_PREAUTH` | No | `TRIGGER_PREAUTH` | `200` |
| A confirmed eligibility check fails | `NOT_ELIGIBLE` | `ELIGIBILITY_FAILED` | No | `ROUTE_TO_WORK_QUEUE` | `200` |
| Demographic mismatch or multiple records | `NEEDS_REVIEW` | `ELIGIBILITY_REVIEW_REQUIRED` | Yes | `ROUTE_TO_WORK_QUEUE` | `200` |
| Payer timeout | `PENDING` | `ELIGIBILITY_PENDING` | No | `RETRY_ELIGIBILITY` | `504` |
| Payer failure | `PENDING` | `ELIGIBILITY_PENDING` | No | `RETRY_ELIGIBILITY` | `503` |

Timeout and payer-failure bodies remain in the same normalized contract and
include first-attempt exponential-backoff metadata. A real task scheduler is not
part of this mock.

## Mock scenarios

| Scenario | Behavior |
| --- | --- |
| `eligible` | All checks pass. |
| `inactive_member` | Membership check fails. |
| `expired_coverage` | Coverage is expired on the service date. |
| `procedure_not_covered` | Procedure benefit check fails. |
| `demographic_mismatch` | Full-name matching fails and requires review. |
| `multiple_records` | Two payer records require human resolution. |
| `timeout` | Returns `PENDING` with retry metadata and HTTP 504. |
| `payer_failure` | Returns `PENDING` with retry metadata and HTTP 503. |

The mock does not enforce an invented Emirates ID checksum or national
validation rule. It validates that the field is present and nonblank, then
compares it exactly with the payer result.

## Architecture

```text
config/
  settings.py             Django and DRF configuration
  urls.py                 Root API, schema, and Swagger routes
eligibility/
  adapters/
    base.py               Stable payer adapter interface
    mock_payer.py         Deterministic synthetic implementation
  migrations/
  admin.py
  models.py               AgentDecision and AuditEvent
  schema_examples.py      Swagger request/response examples
  serializers.py          Nested request and normalized response contracts
  services.py             Four-check workflow and persistence
  urls.py
  views.py
  tests.py
postman/
  Medexa_API.postman_collection.json
```

Views validate HTTP input and choose HTTP status codes. The service owns the
eligibility workflow and records sanitized outcomes. Scenario behavior is
isolated behind `PayerAdapter`; a future DHPO/eClaimLink adapter can implement
the same `lookup` boundary without changing the frontend request or response.

Audit metadata contains rule names/codes, decisions, state transitions, payer
reference IDs, next actions, and retry metadata. It deliberately omits names,
Emirates IDs, dates of birth, member IDs, policy numbers, credentials, and raw
payer payloads.

## Tests

```powershell
python manage.py check
python manage.py makemigrations --check --dry-run
python manage.py test
```

The suite covers health, scenario discovery, every mock payer outcome, nested
and date validation, unsupported scenarios, state transitions, review safety,
retry metadata, decision/audit persistence, audit filtering, PHI-minimized
metadata, schema, and Swagger availability.

## Postman

Import:

```text
postman/Medexa_API.postman_collection.json
```

The collection uses `{{baseUrl}}`, whose default is
`http://127.0.0.1:8000`, and contains health, scenario discovery, all eight
eligibility outcomes, and audit lookup requests. It contains no credentials.

## Feature branch and pull request workflow

Development for this integration belongs on:

```text
feature/eligibility-agent-mock-api
```

Push that branch and open a pull request into the repository's default branch.
Do not merge or push feature work directly to the default branch. Before
committing, confirm that `.env`, SQLite files, `.venv`, caches, secrets, and
temporary files are absent from `git status`.

