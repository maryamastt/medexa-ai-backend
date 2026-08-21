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

```powershell
cd D:\node-medexa-backend
Copy-Item .env.example .env
npm install
npm run start:dev
```

- API: `http://localhost:3000/api/v1`
- Health: `http://localhost:3000/api/v1/health/ready`
- Swagger: `http://localhost:3000/api/docs`

Optional Docker (Postgres + Redis + API):

```powershell
docker compose up --build
```

## Current scope

**Architecture skeleton only** — modules, stubs, health, Swagger. Business logic (eligibility checks, claim flows, real Bedrock invoke) is not implemented yet.
