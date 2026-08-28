# Demo Run — Agent-Driven 4-Patient Journey

Local interactive demo: four seeded patients, minimal facts, agents decide outcomes.

## Prerequisites

1. **Schema**: from `backend/`, run `npx prisma db push` (comment out `RagEmbedding` in `schema.prisma` if pgvector is missing locally).
2. **Nest API** on port **8000** with password DB auth:

```env
PORT=8000
DB_AUTH_MODE=password
DATABASE_URL=postgresql://medexa:medexa@localhost:5432/medexa
PAYER_PROVIDER=mock
DEPLOYMENT_ENVIRONMENT=development
ELIGIBILITY_QA_MODE=true
DEMO_RUN_ENABLED=true
```

3. **Frontend** (`frontend/.env.local`): `NEXT_PUBLIC_TENANT_ID=00000000-0000-4000-8000-000000000001`, Nest base URLs pointing to `:8000/api/v1`.
4. **Seed demo patients**: `npm run seed:demo-run` (from `backend/`).

## Demo Emirates IDs

| Profile | Emirates ID | Payer input | Remittance iterations |
|---------|-------------|-------------|------------------------|
| DEMO-1 | `784-1988-7100001-1` | eligible | 100% pay |
| DEMO-2 | `784-1989-7100002-2` | auth_required | 85% → 100% |
| DEMO-3 | `784-1990-7100003-3` | eligible | denial → 100% |
| DEMO-4 | `784-1991-7100004-4` | eligible | 60% ×2 → 100% |

## Flow

Check-in → Inbox eligibility → Work Queue → Claim Room (scrub/submit/ACK) → auto ERA → Reconciliation agent → Denials/appeal → resubmit loop.

All stage outcomes come from agent pipelines; seed only provides patient/coverage/clinical facts and remittance payment knobs.
