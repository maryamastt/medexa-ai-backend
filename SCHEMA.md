# Medexa schema — full DB + Phase 1 API

Canonical table list (Django models map 1:1). Admin UI groups models **by app**.

## App groups (Django Admin)

| Admin group | Tables |
|-------------|--------|
| **Accounts** | `organizations`, `organization_settings`, `facilities`, `users`, `oauth_identities` |
| **Integrations** | `integration_connections` |
| **Claims** | `payers`, `payer_playbook_items`, `sla_policies`, `patients`, `coverages`, `claims`, `claim_lines`, `claim_status_history`, `claim_missing_info_items`, `claim_comments`, `stays`, `inbox_items` |
| **Encounters** | `encounters`, `encounter_sessions`, `clinical_facts`, `proposed_codes`, `attested_codes` |
| **Agents** | `agents`, `agent_runs`, `agent_decisions`, `human_reviews`, `divergences`, `trust_graduations` (+ M2M junctions) |
| **Eligibility** | `eligibility_checks` |
| **Preauth** | `preauth_requests` |
| **Rules** | `rules`, `rule_citations` |
| **Rag** | `knowledge_documents`, `embedding_chunks` |
| **Documents** | `documents` |
| **Audit** | `audit_events` |
| **Claim_submission** | `claim_submissions` |
| **Reconciliation** | `remittances` |
| **Denials** | `denials`, `appeals`, `complaints` |
| **Analytics** | `impact_metrics` |

Auth user model: `accounts.User` → table `users` (`AUTH_USER_MODEL`).

## Core FK tree (Phase 1 clinical flow)

```text
organizations
  ├── organization_settings
  ├── facilities
  └── users
        └── (clinician on encounters / claims)

patients (org + facility)
  └── coverages → payers
        └──
encounters → proposed_codes / attested_codes / clinical_facts / encounter_sessions
  └── claims → claim_lines / eligibility_checks / preauth_requests / agent_runs
```

## Phase 1 nested HTTP (under `/api/`)

Auth:

- `POST /api/auth/signup/` — full_name, organization, email, password, role (`admin`|`clinician`)
- `POST /api/auth/signin/` — email, password → `{ access, user }`
- `GET /api/me/` — Bearer required

Domain (Bearer required):

- `/api/organization/` → `/facility/` → `/patient/`
- `/api/patient/{id}/encounter/` (+ attest; propose/generate-claim admin)
- `/api/claim/{id}/eligibility|preauth|…`

Roles: **admin** all API; **clinician** create/get patient, start encounter, attest, read org/facility. Facility create = admin only.

## Phase 2

Models exist for submission, remittance, denials, appeals, complaints, stays, inbox, impact metrics — **not** exposed on Phase 1 HTTP yet; browse them in Admin after data exists.
