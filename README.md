# Medexa Node Backend

NestJS + TypeScript modular monolith for Medexa AI Revenue-Cycle Automation (UAE).

Aligned with **BACKEND ARCHITECTURE Rev 3**

## Stack

| Layer | Choice |
| --- | --- |
| Runtime | Node.js LTS + TypeScript + NestJS |
| AI | **Amazon Bedrock** — Claude Sonnet (reason/draft), Claude Haiku (classify) |
| PHI boundary | De-identification / tokenization **before** Bedrock |
| DB | Aurora PostgreSQL + pgvector (local: `pgvector/pgvector`) |
| Cache | Redis |
| Auth | Amazon Cognito (guard stub) |
| Orchestration | AWS Step Functions (client stub) |
| Queues | SQS (stub) |
| Deploy | Docker → ECS Fargate (`me-central-1`) |

## Principles

1. PHI never crosses the AI boundary in the clear.
2. Deterministic rules decide; Claude explains & drafts.
3. Audit-first, append-only.
4. Single AI path: `TokenizationService` → `BedrockGateway` (no OpenAI SDK).

## Layout

```text
src/
  config/
  common/                 # enums, tenancy, filters, interceptors
  infrastructure/         # bedrock, deidentification, rules-engine,
                          # orchestration, queue, cache, storage, identity
  modules/
    accounts|agents|eligibility|preauth|claims|claim-submission|
    encounters|denials|reconciliation|documents|rules|rag|audit|
    analytics|ambient-listening|integrations|health
```

Each domain is a Nest module with controller, service, DTO, entity, and agent stubs under `services/`.

## Local setup

Every developer uses **local Docker Postgres** (password mode). **Aurora IAM is only for the deployed ECS service** — do not point your laptop `.env` at Aurora unless you also have VPN/tunnel and your own AWS SSO login.

From the repository root:

```powershell
Copy-Item .env.example .env
npm install
npm run db:setup
npm run start:dev
```

- API: `http://localhost:8000/api/v1`
- Health: `http://localhost:8000/api/v1/health/ready`
- Swagger: `http://localhost:8000/api/docs`
- Prisma Studio: `npm run db:studio` (uses `DATABASE_URL` on `localhost:5432`)

Useful DB commands:

| Command | Purpose |
| --- | --- |
| `npm run db:setup` | Start Postgres + Redis, apply schema + migrations |
| `npm run db:studio` | Open Prisma Studio |
| `npm run db:seed` | Load local seed data |
| `npm run db:down` | Stop local Postgres + Redis |

Optional full stack in Docker (API + Postgres + Redis):

```powershell
docker compose up --build
```

## Current scope

The Patients WP22/WP23 and Reconciliation implementations from the latest master are preserved.

Eligibility has been migrated to NestJS and TypeScript. It includes:

- Five Eligibility outcomes and four deterministic checks
- Current results, history, and idempotent execution
- Benefit snapshots
- Ambiguity candidates and resolution
- Pending-result retry metadata
- Emergency bypass and retrospective reconciliation
- Reviewer inbox compatibility and FHIR projections
- Tenant scoping, RBAC permissions, audit integration, and QA safety gates

Claim Submission, PreAuth, Denials, and Appeals remain skeleton/stub modules and are not production-complete. Other modules that report a skeleton or stub status must likewise not be presented as production-complete.

## Current production blockers

- Cognito/JWT authentication is not enabled. `x-user-sub` is development-only and must not be exposed on a publicly reachable service.
- Production `PHI_ENCRYPTION_KEY` and `PHI_HMAC_KEY` values are required.
- Live EDCH/DHPO transport and credentials are pending.
- TypeORM database migrations must be run explicitly as a controlled deployment step.
