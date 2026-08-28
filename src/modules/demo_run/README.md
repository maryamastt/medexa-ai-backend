# Demo Run — Agent-Driven 4-Patient Journey

## Principle (read this first)

**Mock data supplies facts and external payer inputs only.** It never defines final agent outcomes.

| Layer | Mock provides | Agents decide |
|-------|---------------|---------------|
| Eligibility | Payer mock scenario key per Emirates ID | Eligibility rules + agent → `EligibilityCheck.outcome` |
| Preauth | Clinical facts (missing docs, auth required) | Preauth rules + agent → evaluation |
| Submission | Assembled claim facts | BRVR scrub + submission pipeline |
| ERA / remittance | Line `paymentAmountAed`, optional `denialCode` on ingest DTO | Reconciliation agent → classify lines, rollup, `nextAction` |
| Denials | Variance amount/code from ERA facts | Appeals agent → draft/score; **resolve** simulates payer decision |

Demo-run **never pre-seeds** agent outcomes. Agents run through real pipelines; `DemoAgentOrchestratorService` persists `AgentDecision` rows and applies each agent's side effects (same pattern as reconciliation ingest).

## Prerequisites

```env
PORT=8000
DB_AUTH_MODE=password
PAYER_PROVIDER=mock
ELIGIBILITY_QA_MODE=true
DEMO_RUN_ENABLED=true
NEXT_PUBLIC_TENANT_ID=00000000-0000-4000-8000-000000000001
```

```bash
npm run seed:demo-run
```

## Demo Emirates IDs

| Profile | Emirates ID | ERA knob sequence (inputs) |
|---------|-------------|----------------------------|
| DEMO-1 | `784-1988-7100001-1` | 100% pay |
| DEMO-2 | `784-1989-7100002-2` | 85% → 100% |
| DEMO-3 | `784-1990-7100003-3` | 0% + PRCE-002 → 100% |
| DEMO-4 | `784-1991-7100004-4` | 60% ×2 → 100% |

## End-to-end flow

1. Check-in → Inbox eligibility (eligibility agent)
2. Work queue → preauth evaluate (preauth agent)
3. Claim room: scrub → submit → ACK (submission agent)
4. Auto ERA ingest → **reconciliation agent** decides POST_PAYMENT vs IN_DENIALS
5. Denials path (if variance):
   - `POST /demo-run/variances/:id/create-denial` (if not persisted)
   - `POST /demo-run/denials/:id/run-pipeline` → appeals agent drafts letter
   - `POST /demo-run/denials/:id/submit-appeal` → mock WP-91 → **PENDING** (no payer ACK)
   - **`POST /denials/:id/resolve`** `{ won | lost }` → **this is the appeal “payer response”**
   - Optional: `POST /demo-run/cases/:id/prepare-claim-resubmit` → WP-78 loop for next ERA knob
6. Claim resubmit + ACK → next remittance input → recon agent again

## Denials — two different “responses”

**A) Mock submit (`submitAppeal`)** — not a payer decision:
- `transactionReference`, `eclaimPayloadId`, `submittedAt`, status `PENDING`
- No XML, no `eclaim_payload`, no EDCH

**B) Simulated payer decision (`POST /denials/:id/resolve`)** — the real outcome today:
- `won` → variance RECOVERED, case may → PAID
- `lost` → variance WRITTEN_OFF
- Does **not** auto-trigger claim resubmit

**WP-78 claim resubmit** is a separate explicit step when you need another ERA iteration.

## UI

- Claims page → **Demo run panel** on UUID case rows
- Work queue → **Demo run queue (live)** tab
- Inbox → **Open in Claims Work Queue** when `caseId` exists

## Scope boundary

All demo-run behaviour lives under `backend/src/modules/demo_run/` plus:

- `DEMO_RUN_ENABLED=true` gates the TypeORM UUID subscriber (check-in/eligibility inserts during local demo only).
- One existing hook in `ClaimSubmissionService.captureAcknowledgement` → `onClaimAcknowledged` (ERA auto-ingest).
- Eligibility bootstrap hook (`runDemoBootstrap`) when demo is enabled.

No other production modules are modified for agent timelines or submission recording — use the **Demo run panel** APIs instead.

See **[DEMO_TEST_GUIDE.md](./DEMO_TEST_GUIDE.md)** for step-by-step UI walkthrough, per-patient expectations, and troubleshooting.
