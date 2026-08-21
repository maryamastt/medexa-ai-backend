# Medexa Node Backend — Structure Guide (Simple Words)

This guide explains **`node-medexa-backend`** so you can code in the right place without guessing.

It also compares everything to the existing Python Django backend in **`backend/`**, because that is where the real RCM business logic lives today. The Nest project is the **new house**; Django is the **old house with the furniture**.

---

## 1. What is this project?

`node-medexa-backend` is a **NestJS + TypeScript** backend for Medexa (UAE healthcare revenue-cycle: eligibility → pre-auth → claims → reconciliation → denials).

Think of it as:

| Idea | Meaning |
| --- | --- |
| **Modular monolith** | One deployable API, but code split into clear domains (accounts, claims, reconciliation, …) |
| **NestJS** | The framework (like Django + DRF, but for Node/TypeScript) |
| **Skeleton** | Many folders and stubs exist; full business logic is still being ported from Django |

**Stack (target):**

- Node.js + TypeScript + NestJS
- PostgreSQL (Aurora / local `pgvector`) via **Prisma**
- Redis
- Amazon Bedrock (Claude) for AI — never with raw PHI
- Cognito for auth, S3 / SQS / Step Functions for platform services
- Docker → ECS Fargate in production

---

## 2. The whole repo at a glance

```text
node-medexa-backend/
├── src/                    ← ALL application code you edit day-to-day
│   ├── main.ts             ← starts the server
│   ├── app.module.ts       ← plugs every module together
│   ├── config/             ← settings from .env
│   ├── common/             ← shared helpers (tenant, enums, errors)
│   ├── infrastructure/     ← AWS / Redis / AI adapters
│   └── modules/            ← business domains (like Django apps)
├── prisma/                 ← database schema (tables & relations)
├── dist/                   ← compiled JavaScript (do not edit)
├── node_modules/           ← installed packages (do not edit)
├── docker-compose.yml      ← local Postgres + Redis + API
├── Dockerfile
├── package.json            ← dependencies + npm scripts
├── nest-cli.json           ← Nest build config
├── tsconfig.json           ← TypeScript config
├── .env / .env.example     ← secrets and local settings
├── README.md
└── STRUCTURE_GUIDE.md      ← this file
```

### Same idea in Django

```text
backend/
├── manage.py               ← like main.ts (entry for commands / runserver)
├── config/                 ← settings, urls, celery  ≈ Nest config + main wiring
├── apps/                   ← domains  ≈ Nest modules/
│   ├── common/             ≈ Nest common/ (+ some infra)
│   ├── reconciliation/
│   ├── claims/
│   └── …
├── requirements.txt        ≈ package.json
└── Dockerfile
```

---

## 3. How a request travels (simple story)

1. Browser / frontend calls `http://localhost:3000/api/v1/...`
2. **`main.ts`** already started Nest with global validation, CORS, Swagger
3. Nest finds the right **controller** (HTTP door)
4. Controller checks the **DTO** (is the JSON shape valid?)
5. Controller calls a **service** (business work)
6. Service may:
   - talk to the DB via **Prisma**
   - call **infrastructure** (Redis, S3, Bedrock after tokenization)
   - call another **module**
7. Response goes back as JSON

**Django twin:** `urls.py` → `views.py` → serializer validate → `services.py` → ORM → response.

---

## 4. Layer map — where does code belong?

Use this decision tree every time:

```text
Is it a port, API prefix, AWS region, DATABASE_URL?
  → src/config/

Is it shared by many domains (tenant id, shared enums, error format, request id)?
  → src/common/

Is it talking to Bedrock, Redis, S3, SQS, Cognito, Step Functions?
  → src/infrastructure/

Is it RCM business for one area (eligibility, recon, denials, …)?
  → src/modules/<that-area>/

Is it a real database table / column / foreign key?
  → prisma/schema.prisma   (then migrate)
```

| Nest folder | Simple meaning | Django cousin |
| --- | --- | --- |
| `config/` | App settings from env | `config/settings.py` |
| `common/` | Shared app glue | `apps/common/` |
| `infrastructure/` | Outside-world adapters | Celery, Redis, S3, Bedrock helpers (often scattered) |
| `modules/` | Product features | `apps/*` |
| `prisma/` | DB schema | `models.py` + `migrations/` |

---

## 5. Root files you should know

### `src/main.ts`
Starts Nest. Sets:

- Global URL prefix (`api/v1` by default)
- Validation pipe (rejects bad fields)
- CORS
- Swagger at `/api/docs`
- Listen port (default `3000`)

**Django:** mix of `manage.py runserver`, `config/settings.py`, DRF defaults.

### `src/app.module.ts`
The root Nest module. It **imports** config, common, infrastructure, and every domain module.

**Django:** `INSTALLED_APPS` + root `urls.py` wiring.

When you add a new domain module, you must import it here (or it will never load).

### `package.json`
- Dependencies (Nest, Prisma, AWS SDK, Redis, …)
- Scripts: `npm run start:dev`, `build`, `test`, …

**Django:** `requirements.txt` + make/scripts.

### `docker-compose.yml`
Local stack:

- `api` — Nest app
- `postgres` — `pgvector/pgvector:pg16`
- `redis` — Redis 7

### `dist/` and `node_modules/`
Generated / installed. Never put business logic there. Edit `src/` only.

---

## 6. `src/config/` — settings

```text
src/config/
├── config.module.ts
└── configuration.ts
```

`configuration.ts` reads environment variables into a typed object, for example:

- `PORT`, `API_PREFIX`, `CORS_ALLOWED_ORIGINS`
- `DATABASE_URL`
- `REDIS_URL`
- Bedrock model IDs / guardrails
- Cognito pool / client
- Step Functions ARN, SQS URL, S3 bucket
- Tenant header name (`x-tenant-id`)

**Do:** change ports, regions, feature env flags here.  
**Don’t:** put remittance matching or appeal logic here.

**Django:** `config/settings.py` + `.env`.

---

## 7. `src/common/` — shared application glue

```text
src/common/
├── common.module.ts
├── enums.ts
├── filters/
│   └── http-exception.filter.ts      ← consistent API errors
├── interceptors/
│   └── request-id.interceptor.ts     ← x-request-id / correlation
└── tenancy/
    └── tenancy.service.ts            ← who is the current tenant?
```

### What belongs in common?

- Shared **enums** used across modules
- **Tenancy** resolution (JWT / `x-tenant-id`)
- Global HTTP **error shape**
- Request **correlation IDs**

### What does *not* belong in common?

- Domain workflows (flag variance, submit claim)
- Direct Bedrock / S3 / SQS calls (those go to infrastructure)
- Prisma models (those go in `prisma/schema.prisma`)

**Django:** `apps/common/` (`enums.py`, `tenancy.py`, middleware, API helpers).  
In Django, PHI de-identification also lives under common; in Nest it was moved to **infrastructure** so the AI boundary is obvious.

---

## 8. `src/infrastructure/` — talking to the outside world

This folder is the **platform adapter layer**. Domain modules should call these services instead of sprinkling AWS SDK calls everywhere.

```text
src/infrastructure/
├── infrastructure.module.ts          ← re-exports all infra modules
├── bedrock/                          ← Claude via Amazon Bedrock only
├── deidentification/                 ← tokenize PHI BEFORE Bedrock
├── rules-engine/                     ← deterministic rule evaluation
├── orchestration/                    ← AWS Step Functions client
├── queue/                            ← SQS client
├── cache/                            ← Redis client
├── storage/                          ← S3 client
└── identity/                         ← Cognito auth guard
```

### Simple meanings

| Folder | Job in one sentence |
| --- | --- |
| **bedrock** | Send prompts to Claude Sonnet/Haiku |
| **deidentification** | Replace names/Emirates IDs with tokens before AI |
| **rules-engine** | Run hard rules (approve/deny/match) without an LLM |
| **orchestration** | Start/track long multi-step workflows (Step Functions) |
| **queue** | Put background jobs on SQS |
| **cache** | Fast shared memory (idempotency keys, locks, cache) |
| **storage** | Put/get files in S3 (ERA XML, clinical docs) |
| **identity** | Check Cognito JWT / protect routes |

### Hard product rule

```text
TokenizationService  →  BedrockGateway
```

Never send clear PHI to Bedrock. Never call OpenAI (or any other LLM) directly from a domain module.

**Django cousins:** Celery (`config/celery.py`), Redis, S3 usage, `apps/common/deidentification.py`, rules matching in `apps/rules/`, Cognito JWT auth.

---

## 9. `src/modules/` — the business domains

Each folder under `modules/` is one **product area**, like one Django app.

```text
src/modules/
├── accounts/
├── agents/
├── ambient-listening/
├── analytics/
├── audit/
├── claim-submission/
├── claims/
├── denials/
├── documents/
├── eligibility/
├── encounters/
├── health/
├── integrations/
├── preauth/
├── rag/
├── reconciliation/          ← most fleshed-out today
└── rules/
```

### Nest module ↔ Django app

| Nest module | Django app | What it is for |
| --- | --- | --- |
| `accounts` | `apps/accounts` | Tenants, facilities, users |
| `agents` | `apps/agents` | Agent decisions, shadow mode, graduation |
| `eligibility` | `apps/eligibility` | Is the patient covered? |
| `preauth` | `apps/preauth` | Prior authorization |
| `claims` | `apps/claims` | Case, service lines, payment status ledger |
| `claim-submission` | `apps/claim_submission` | Build & submit eClaims |
| `encounters` | `apps/encounters` | Visits, encounters, notes |
| `denials` | `apps/denials` | Denial cases & appeals |
| `reconciliation` | `apps/reconciliation` | ERA / remittances / variances |
| `documents` | `apps/documents` | Attachments metadata |
| `rules` | `apps/rules` | Rule catalog / BRVR-style rules |
| `rag` | `apps/rag` | Vector search over policies |
| `audit` | `apps/audit` | Append-only audit ledger |
| `analytics` | `apps/analytics` | KPIs / ROI metrics |
| `ambient-listening` | `apps/ambient_listening` | Clinical scribe / audio |
| `integrations` | `apps/integrations` | DHA / eClaimLink / DHPO wire adapters |
| `health` | (ops only) | Liveness / readiness / landing page |

Django also has **`canonical` / `group_d`** (FHIR). Nest does not have matching first-class modules yet.

---

## 10. Anatomy of one Nest module (very important)

Most modules look like this:

```text
modules/<name>/
├── <name>.module.ts          ← Nest wiring (providers, controllers, exports)
├── <name>.controller.ts      ← HTTP routes
├── <name>.service.ts         ← main façade / orchestration
├── dto/                      ← request/response validation shapes
├── entities/                 ← TypeScript domain types (NOT the DB tables)
└── services/                 ← smaller use-case services / agents
```

### File-by-file in simple words

| File / folder | Job | Django twin |
| --- | --- | --- |
| `*.module.ts` | Registers this feature with Nest DI | app `apps.py` + import side-effects |
| `*.controller.ts` | HTTP endpoints (`GET`/`POST`/…) | `views.py` + `urls.py` |
| `*.service.ts` | Entry service the controller calls | top-level functions in `services.py` |
| `dto/` | “What JSON is allowed in/out?” | `serializers.py` |
| `entities/` | TS shapes for coding / docs | dataclasses / type hints (not migrations) |
| `services/` | Split use-cases (ingest, match, flag…) | helpers inside `services.py` / extra modules |
| `*.spec.ts` | Unit tests | `tests.py` |

### Important distinction: `entities/` vs Prisma

- **`entities/*.ts`** = TypeScript types used in code
- **`prisma/schema.prisma`** = real PostgreSQL tables

Do **not** invent a second database schema inside `entities/`. Persist via Prisma.

### Nest DI words (quick)

- **Controller** — receives HTTP
- **Provider / Service** — injectable class with logic
- **Module** — bag that declares controllers + providers and can export them for other modules

**Django:** less formal DI; you import functions/classes directly.

---

## 11. Deep dive: `modules/reconciliation/` (best example)

This module is the clearest map of Django → Nest.

```text
modules/reconciliation/
├── reconciliation.module.ts
├── reconciliation.controller.ts
├── reconciliation.service.ts
├── reconciliation.spec.ts
├── enums.ts
├── dto/
│   ├── ingest-remittance.dto.ts
│   ├── remittance-worklist.dto.ts
│   ├── post-payment.dto.ts
│   ├── flag-variance.dto.ts
│   ├── resolve-variance.dto.ts
│   ├── resolve-exception.dto.ts
│   └── review-agent-decision.dto.ts
├── entities/
│   └── reconciliation.types.ts
└── services/
    ├── remittance-ingest.service.ts      # WP-79
    ├── line-matching.service.ts          # WP-80
    ├── line-classification.service.ts    # WP-81
    ├── rollup.service.ts                 # WP-82
    ├── payment-posting.service.ts        # WP-83
    ├── variance.service.ts               # WP-84 / WP-85
    ├── exception-gate.service.ts         # WP-86
    ├── appeal-scoring.service.ts
    └── reconciliation-agent.ts
```

### Compared to Django reconciliation

| Nest | Django |
| --- | --- |
| many files under `services/` | mostly `apps/reconciliation/services.py` |
| `dto/` | `serializers.py` / `api_serializers.py` |
| `controller` | `views.py` / `api_views.py` + `urls.py` |
| `enums.ts` | pieces of `apps/common/enums.py` |
| Prisma models `Remittance`, `Variance`, … | `apps/reconciliation/models.py` (+ claims/denials FKs) |

### Work packages (WP-79 … WP-86) in plain English

| WP | Meaning | Nest service |
| --- | --- | --- |
| 79 | Ingest ERA / remittance | `remittance-ingest.service.ts` |
| 80 | Match remit lines to claim lines | `line-matching.service.ts` |
| 81 | Classify matched/underpaid/short/unmatched | `line-classification.service.ts` |
| 82 | Roll up claim totals / status | `rollup.service.ts` |
| 83 | Post payment (finalize match) | `payment-posting.service.ts` |
| 84/85 | Flag variance & route to appeal | `variance.service.ts` (+ scoring) |
| 86 | Exception gate for unmatched lines | `exception-gate.service.ts` |

When porting from Django, copy behavior from `backend/apps/reconciliation/services.py` into these Nest services — don’t invent a new workflow.

---

## 12. Other modules — what each one is for

### `accounts`
Who can log in, which clinic/tenant they belong to, facilities.

### `agents`
Shared agent machinery: writing decisions, shadow comparisons, base agent helpers, model gateway wrappers.

### `eligibility`
Check coverage / benefits before care. May call rules + (later) payer APIs.

### `preauth`
Prior authorization assessment and related agent stubs.

### `claims`
The central **Case** aggregate: patient case, service lines, status history (payment status axis, etc.).

### `claim-submission`
Turning a case into a claim payload and submitting to the clearinghouse path.

### `encounters`
Visit / encounter / consultation note clinical context.

### `denials`
Denial cases and appeal drafting/status. Reconciliation routes recoverable shortfalls here.

### `documents`
Metadata for uploaded files (actual blobs go to S3 via infrastructure).

### `rules`
Managing rule definitions used by the deterministic engine.

### `rag`
Retrieve regulatory / payer policy snippets (pgvector) for explanations — not for hard decisions.

### `audit`
Immutable audit events (hash-chain style in the Django design).

### `analytics`
KPI / ROI style metrics (Impact page numbers, etc.).

### `ambient-listening`
Clinical ambient / scribe features.

### `integrations`
Wire adapters: parse/send DHA / eClaimLink / DHPO style payloads. Keep raw XML here, not deep inside domain services.

### `health`
Ops endpoints: ready/live checks and a simple root page. Not RCM business.

---

## 13. `prisma/` — the database

```text
prisma/
├── schema.prisma       ← tables, enums, relations
└── .gitkeep
```

Plus root file:

- `prisma.config.ts` — points Prisma at `schema.prisma` and `DATABASE_URL`

### What Prisma is (simple)

Prisma is the **ORM + schema tool** for Nest:

| Prisma | Django |
| --- | --- |
| `schema.prisma` | all `models.py` files combined |
| `prisma migrate` | `manage.py makemigrations` / `migrate` |
| `@prisma/client` | Django ORM queryset API |
| Prisma Studio | rough cousin of Django admin (browse data) |

### Models already sketched in schema (examples)

- `Tenant`, `AppUser`
- `Payer`, `DenialCode`
- `Case`, `ServiceLine`, `CaseStatusHistory`
- `ClaimSubmission`
- `Remittance`, `RemitLine`, `Reconciliation`, `Variance`, `ReconException`
- `DenialCase`, `Appeal`
- `AgentDecision`, `AuditEvent`

These align with Django tables used by reconciliation and denials.

### Coding rule

1. Change tables in `prisma/schema.prisma`
2. Run a Prisma migrate / generate
3. Use the generated client in Nest services

Do not hand-write SQL schema in random TS files unless you have a strong reason (and still keep Prisma as source of truth).

---

## 14. Product principles baked into this structure

1. **Rules decide; LLMs explain/draft**  
   Matching, posting, routing = deterministic services / rules-engine. Claude drafts narrative only.

2. **PHI boundary**  
   `deidentification` → `bedrock`. No clear patient identity in model prompts.

3. **Tenant isolation**  
   Multi-clinic data must stay separated (RLS / tenant context). Always resolve tenant before querying.

4. **Audit first**  
   Important money actions should leave an audit trail (`audit` module).

5. **Wire adapters stay at the edge**  
   Raw ERA XML belongs in `integrations` / ingest adapters, not smeared across every service.

---

## 15. Local day-to-day workflow

```powershell
cd c:\medexa-main\node-medexa-backend
Copy-Item .env.example .env   # if needed
npm install
npm run start:dev
```

Useful URLs:

- API: `http://localhost:3000/api/v1`
- Health: `http://localhost:3000/api/v1/health/ready`
- Swagger: `http://localhost:3000/api/docs`

Optional full stack:

```powershell
docker compose up --build
```

---

## 16. How to add a new feature (checklist)

Example: “add resolve-variance endpoint behavior”

1. **DTO** — request body in `modules/reconciliation/dto/`
2. **Service method** — logic in `services/variance.service.ts` (or façade)
3. **Controller route** — thin HTTP method calling the service
4. **Prisma** — only if DB shape changes
5. **Module** — register new provider if you created a new class
6. **AppModule** — only if you created a brand-new domain module
7. **Test** — `*.spec.ts` or integration test
8. **Compare Django** — copy edge cases from `backend/apps/reconciliation/services.py`

---

## 17. Common mistakes (avoid these)

| Mistake | Why it’s wrong | Do this instead |
| --- | --- | --- |
| Put Bedrock calls in a random domain service | Breaks PHI / single AI path | Use deidentification + Bedrock gateway |
| Treat `entities/` as the database | Dual schemas drift | Change Prisma schema |
| Put remittance logic in `common/` | Common becomes a junk drawer | Put it in `modules/reconciliation` |
| Call AWS SDK from every module | Hard to test / rotate credentials | Use `infrastructure/*` clients |
| Ignore Django behavior | Nest will “feel done” but be wrong | Port rules from Django services |
| Edit `dist/` | Gets overwritten on build | Edit `src/` |

---

## 18. Django ↔ Nest cheat sheet

| You want to… | In Django you open… | In Nest you open… |
| --- | --- | --- |
| Change env/settings | `config/settings.py` | `src/config/configuration.ts` + `.env` |
| Add HTTP endpoint | `views.py` + `urls.py` | `*.controller.ts` |
| Validate request body | `serializers.py` | `dto/*.dto.ts` |
| Write business logic | `services.py` | `*.service.ts` / `services/*.ts` |
| Change a table | `models.py` + migration | `prisma/schema.prisma` + migrate |
| Shared enum | `apps/common/enums.py` | `src/common/enums.ts` (or module enums) |
| Tenant context | `apps/common/tenancy.py` | `src/common/tenancy/` |
| Queue background job | Celery task | `infrastructure/queue` (+ worker later) |
| Call Claude | Bedrock helper | `infrastructure/bedrock` after tokenization |
| Auth | Cognito / JWT middleware | `infrastructure/identity` |
| Domain package | `apps/<name>/` | `src/modules/<name>/` |

---

## 19. Current maturity (honest)

| Area | Nest today | Django today |
| --- | --- | --- |
| Folder architecture | Strong | Strong (app-based) |
| Reconciliation split services | Present (stubs / growing) | Mature `services.py` |
| Denials / claims / eligibility | Mostly shells | Much more complete |
| Prisma schema | Started (recon-aligned) | Full models + migrations |
| Live Bedrock / Cognito / SQS | Clients/stubs | Mixed / env-dependent |
| Seeds / Postman flows | Limited | Rich (`seed_recon_demo`, Postman docs) |

**Practical advice:** while Nest catches up, treat Django as the **behavior reference**, Nest as the **target structure**.

---

## 20. One-page mental model

```text
                    ┌──────────────────────────┐
   Frontend         │  Controllers (HTTP/DTO)  │
                    └────────────┬─────────────┘
                                 │
                    ┌────────────▼─────────────┐
                    │  Module services         │
                    │  (RCM business rules)    │
                    └──────┬───────────┬───────┘
                           │           │
              ┌────────────▼──┐   ┌────▼────────────┐
              │ Prisma / DB   │   │ Infrastructure  │
              │ (Postgres)    │   │ Bedrock, Redis  │
              └───────────────┘   │ S3, SQS, Cognito│
                                  └─────────────────┘

   Shared across everything:  config + common (tenant, enums, errors)
```

---

## 21. Where to read next

- `README.md` — quick start & principles  
- `ARCHITECTURE_AND_RECONCILIATION_ANALYSIS.md` — deep recon blueprint  
- Django `backend/apps/reconciliation/services.py` — source of truth for WP-79…86  
- Django `backend/postman/RECONCILIATION_TESTING.md` — API walkthrough  

---

*Last updated for the Nest modular-monolith layout under `src/` + Prisma. Update this guide when you add new top-level folders or change the module contract.*
