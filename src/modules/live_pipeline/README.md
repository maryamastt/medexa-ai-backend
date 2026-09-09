# Live Pipeline Agent Lab

Internal 5-agent harness for `/live-demo`. Invokes production agent code paths on demo mock **inputs only**; all decisions and routes come from agent output.

## Prerequisites

```env
LIVE_PIPELINE_ENABLED=true
DEMO_RUN_ENABLED=true
PAYER_PROVIDER=mock
ELIGIBILITY_QA_MODE=true
NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:8000/api/v1
NEXT_PUBLIC_TENANT_ID=00000000-0000-4000-8000-000000000001
```

Seed order:

```powershell
cd backend
npm run db:reset-local
npm run seed:demo-run
```

Principal must hold `preauth:read`, `preauth:write`, `agent:run`, `eligibility:run` (coordinator desk in dev QA mode).

## Routes

| Method | Path |
|--------|------|
| GET | `/api/v1/demo/live-pipeline/readiness` |
| POST | `/api/v1/demo/run-live-pipeline/` |
| GET | `/api/v1/demo/status/:operationId/` |
| POST | `/api/v1/demo/status/:operationId/confirm-eligibility/` |
| POST | `/api/v1/demo/status/:operationId/satisfy-docs/` |
| POST | `/api/v1/demo/status/:operationId/submit-claim/` |

## Staged flow

1. **Start** — check-in + eligibility → `AWAITING_ELIGIBILITY_CONFIRM`
2. **Confirm eligibility** — bootstrap case + PreauthAgent (+ claim assemble/scrub if clear)
3. **Satisfy docs** (DEMO-2) — doc-gate resume
4. **Submit claim** — SubmissionAgent submit/ack + ERA artifact + recon (+ appeals if denial handoff)

## Single-instance store

Run state lives in an in-memory `Map` (`LivePipelineRunStore`). **Not safe behind load balancers** — process restart returns `404 RUN_NOT_FOUND`. Start a new run after restart.

## E2E

```powershell
cd backend
LIVE_PIPELINE_ENABLED=true DEMO_RUN_ENABLED=true npm run live-pipeline:e2e
```

Override base URL: `LIVE_PIPELINE_E2E_BASE_URL=http://127.0.0.1:8000/api/v1`

## Agent-authorship invariants

- Verbatim `input_payload` / `output_payload` from agent returns
- No fixture merge during live runs (UI fixture mode only when lab disabled)
- Routing from pure functions in `live-pipeline-routing.ts`
- Evidence ids for Postgres verification
