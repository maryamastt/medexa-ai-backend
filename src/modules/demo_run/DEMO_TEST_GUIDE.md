# Demo Run — Manual Test Guide (4 Patients)

Step-by-step guide for walking all four demo patients through the live UI. Outcomes come from **real agents** (eligibility, preauth, submission, reconciliation, appeals). Mock data only supplies **facts** (Emirates ID → payer scenario, clinical doc flags, remittance line amounts).

---

## Before you start

### 1. Database and seed

PostgreSQL must be running with schema applied (`DATABASE_URL` in `backend/.env`).

```bash
cd backend
npm run seed:demo-run
```

This creates tenant `00000000-0000-4000-8000-000000000001`, payer **NextCare Demo**, and four patients with coverage.

### 2. Backend env (`backend/.env`)

```env
PORT=8000
DB_AUTH_MODE=password
DATABASE_URL=postgresql://medexa:medexa@localhost:5432/medexa
PAYER_PROVIDER=mock
DEMO_RUN_ENABLED=true
DEPLOYMENT_ENVIRONMENT=development
CORS_ALLOWED_ORIGINS=http://localhost:3001
```

Start Nest:

```bash
cd backend
npm run dev
```

### Sandbox on port 8001 (E2E / avoid clashing with :8000 dev)

Keep your normal dev server on **8000**; run a second instance for automated smoke tests:

```powershell
cd backend
npm run build
$env:PORT='8001'
$env:DEMO_RUN_ENABLED='true'
$env:PAYER_PROVIDER='mock'
$env:DB_AUTH_MODE='password'
node dist/main.js
```

E2E (defaults to `http://127.0.0.1:8001/api/v1`):

```powershell
$env:DEMO_RUN_ENABLED='true'
npm run demo-run:e2e
```

Override base URL: `DEMO_E2E_BASE_URL=http://127.0.0.1:8001/api/v1`.

### 3. Frontend env (`frontend/.env.local`)

Already aligned if you use the repo defaults:

```env
NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:8000/api/v1
NEXT_PUBLIC_TENANT_ID=00000000-0000-4000-8000-000000000001
NEXT_PUBLIC_DEMO_RUN_ENABLED=true
NEXT_PUBLIC_NEST_USER_SUB=local:recon-demo-reviewer
ELIGIBILITY_PROXY_MODE=local-qa
ELIGIBILITY_MOCK_USER_SUB=eligibility-qa-reviewer
```

Start Next:

```bash
cd frontend
npm run dev
```

Open **http://localhost:3001**.

### 4. Demo patients (lookup at check-in)

| Profile | Patient | Emirates ID | Story |
|---------|---------|-------------|-------|
| **DEMO-1** | Fatima Al Maktoum | `784-1988-7100001-1` | Clean path — full pay on first ERA |
| **DEMO-2** | Omar Al Nuaimi | `784-1989-7100002-2` | Auth required + missing docs → 85% pay → full pay on resubmit |
| **DEMO-3** | Layla Al Qasimi | `784-1990-7100003-3` | Full denial (`PRCE-002`) → appeal → resolve |
| **DEMO-4** | Hassan Al Ketbi | `784-1991-7100004-4` | Partial pay twice (60%) → full pay on third ERA |

---

## Shared journey (every patient)

Use this checklist once per patient. Screens and expected updates are the same; **patient-specific differences** are in the next section.

### Step A — Check-in & eligibility

| | |
|---|---|
| **Go to** | `/new-medexa/check-in` |
| **Do** | Enter the patient **Emirates ID** → resolve patient → pick coverage → department + service → **Register visit** |
| **Expect** | Eligibility runs automatically. Outcome badge updates (e.g. `ELIGIBLE`). DEMO-2 may show **authorization advisory** from payer mock (`auth_required`). |
| **Agent** | Eligibility agent writes `AgentDecision` (visible later on claim page). |
| **Backend** | On eligible outcome, `DemoCaseBootstrapService` creates a **Case** (`workflowStep: Pre-Authorization`, `agentDecision: PENDING`). |

### Step B — Inbox (optional confirmation)

| | |
|---|---|
| **Go to** | `/inbox` |
| **Do** | Open the new eligibility review item |
| **Expect** | Deterministic outcome, readiness score, explanation. If a case was bootstrapped, link **Open in Claims Work Queue →** appears. |
| **Click** | Link → `/claims/{caseId}` |

### Step C — Work queue

| | |
|---|---|
| **Go to** | `/claims?view=queue` |
| **Do** | Filter **Demo run queue (live)** (default when live API is configured) |
| **Expect** | Row for this case: case ref, workflow step, `agentDecision`, recent agent snippet. DEMO profile key shown via demo metadata. |
| **Click** | Row → claim detail |

### Step D — Claim room + demo panel (preauth → submission)

| | |
|---|---|
| **Go to** | `/claims/{caseId}` |
| **Panel** | **Demo run — agent journey** (top of page, above Claim Room) |

**DEMO-2 only — before scrub:**

| Button | Expect |
|--------|--------|
| **Satisfy missing docs** | Clinical doc facts marked satisfied. Preauth agent can proceed on next evaluation. Success message in panel. |

**All patients — submission path:**

| Button | Expect in panel | Expect elsewhere |
|--------|-----------------|------------------|
| **Run scrub** | Message: scrub complete. **AgentDecision timeline** gains submission/scrub agent entry with decision + explanation. | Claim Room may show readiness / scrub status. |
| **Submit claim** | Message: claim submitted. Timeline updates. | Submission status moves toward submitted. |
| **Capture ACK** | Message: ACK captured — ERA auto-ingests. Timeline gains recon/submission entries. | **First remittance** ingested using profile knob set **#1** (see per-patient table below). |

> **Important:** ERA line amounts are **inputs**. The **reconciliation agent** decides underpaid vs paid, variance routing, and `nextAction` — not the mock file.

### Step E — Reconciliation

| | |
|---|---|
| **Go to** | `/reconciliation` |
| **Expect after ACK** | New remittance row for the claim. Classification depends on recon agent (matched, underpaid, in denials, etc.). |
| **Variance** | If underpaid/denied, variance may show **INVESTIGATING** and route toward appeal. Recon may auto-create a **denial_case** in DB. |

### Step F — Denials / appeal (when recon creates a denial)

Back on **`/claims/{caseId}`** — denial section appears when a denial row exists.

| Button | What it simulates | UI / status expect |
|--------|-------------------|---------------------|
| **Run appeal pipeline** | Appeals agent intake | **Appeal draft** text appears in panel. Timeline: appeals agent decision. |
| **Mock submit appeal** | WP-91 “sent to payer” | Status **PENDING**. **Not** a payer decision — no XML, no EDCH ACK. |
| **Resolve won** | Payer pays on appeal (`POST /denials/:id/resolve`) | Denial **WON**, variance **RECOVERED**, case may → **PAID**. |
| **Resolve lost** | Payer upholds denial | Denial **LOST**, variance **WRITTEN_OFF**. |
| **Prepare claim resubmit** | Opens WP-78 loop for **next ERA knob** | Workflow returns to **Claim Submission**; `eraIteration` advances. Does **not** auto-resubmit — you must scrub/submit/ACK again. |

**Two “responses” (do not confuse):**

- **Mock submit** = “we sent the letter” → `PENDING` only.
- **Resolve won/lost** = the only simulated **payer appeal outcome** today.

### Step G — AgentDecision timeline (sanity check)

On the claim page demo panel, scroll **AgentDecision timeline**. After each action you should see entries such as:

- Eligibility / Preauth / Submission / Reconciliation / Appeals agents
- **Decision** + **explanation** + timestamp

If the timeline is empty after eligibility, the case may not have reached that pipeline step yet.

### Step H — Second ERA iteration (partial-pay profiles)

When a profile has multiple remittance knob sets:

1. **Prepare claim resubmit** (demo panel)
2. **Run scrub → Submit claim → Capture ACK** again
3. Auto ERA uses the **next** knob in the profile sequence

Or use **Receive different ERA** with manual **pay ratio** / **denial code** to re-run recon without advancing the sequence.

---

## Per-patient expected paths

### DEMO-1 — Fatima (`784-1988-7100001-1`)

| Stage | Input fact | Typical agent outcome |
|-------|------------|------------------------|
| Eligibility | `eligible` payer mock | ELIGIBLE |
| Preauth | Docs ready, no auth required | Proceed toward submission |
| ERA (1st ACK) | `payRatio: 1.0` (100%) | Recon: matched / post-payment — **no denial panel** |
| Appeal | — | Not expected |

**Success criteria:** Full journey to paid/matched without denial section appearing.

---

### DEMO-2 — Omar (`784-1989-7100002-2`)

| Stage | Input fact | Typical agent outcome |
|-------|------------|------------------------|
| Eligibility | `auth_required` payer mock | ELIGIBLE with **auth advisory** |
| Preauth | `docReady: false` | Blocked until **Satisfy missing docs** |
| ERA pass 1 | `payRatio: 0.85` | Underpayment (~15% variance) — recon flags underpaid |
| ERA pass 2 | After **Prepare claim resubmit** + resubmit + ACK: `payRatio: 1.0` | Recon moves toward matched/paid |

**UI tip:** Use **Satisfy missing docs** before scrub if preauth stays blocked.

---

### DEMO-3 — Layla (`784-1990-7100003-3`)

| Stage | Input fact | Typical agent outcome |
|-------|------------|------------------------|
| Eligibility | `eligible` | ELIGIBLE |
| Preauth | Auth required, docs ready | Preauth evaluation runs |
| ERA pass 1 | `payRatio: 0`, `denialCode: PRCE-002` | Full underpay / denial routing — **denial panel appears** |
| Appeal | Run pipeline → mock submit → **Resolve won** | Draft letter → PENDING → WON / RECOVERED |
| ERA pass 2 (optional) | After resubmit loop: `payRatio: 1.0` | Clean close if you want a second remittance |

**Recommended demo script:** Resolve **won** to show recovery. Try **Resolve lost** on a **separate** run to show write-off (do not expect auto-resubmit).

---

### DEMO-4 — Hassan (`784-1991-7100004-4`)

| Stage | Input fact | Typical agent outcome |
|-------|------------|------------------------|
| Eligibility | `eligible` | ELIGIBLE |
| Preauth | Partial auth (`billedUnits: 2`, `authorizedUnits: 1`) | Preauth agent evaluates unit mismatch |
| ERA pass 1 | `payRatio: 0.6` | ~40% underpay |
| ERA pass 2 | After resubmit: `payRatio: 0.6` again | Another partial cycle |
| ERA pass 3 | After second resubmit: `payRatio: 1.0` | Full pay / matched |

**Success criteria:** Three ACK cycles (or two **Prepare claim resubmit** loops) before recon settles clean.

---

## Screen reference

| Screen | URL | What updates during demo |
|--------|-----|--------------------------|
| Check-in | `/new-medexa/check-in` | Eligibility outcome badge |
| Inbox | `/inbox` | Review fields, case link |
| Work queue | `/claims?view=queue` → **Demo run queue (live)** | Live cases from Nest |
| Claim detail | `/claims/{uuid}` | Demo panel, timeline, Claim Room |
| Reconciliation | `/reconciliation` | Remittance rows, variance status |
| Denial recovery (mock UI) | `/denial-recovery/appeals` | **Not** wired to live demo-run — use claim demo panel for appeals |

---

## Troubleshooting

| Symptom | Check |
|---------|--------|
| Demo panel missing | `NEXT_PUBLIC_API_BASE_URL` set; case ID is a UUID; backend `DEMO_RUN_ENABLED=true` |
| Patient not found at check-in | Re-run `npm run seed:demo-run`; Emirates ID typed exactly; restart Nest + Next after code updates |
| **Permission denied at check-in** | Re-run `npm run seed:demo-run` (seeds `eligibility-qa-reviewer` on demo tenant with `eligibility:read`). Restart Nest after seed. |
| Patient not found (after permission fix) | Ensure `NEXT_PUBLIC_TENANT_ID=00000000-0000-4000-8000-000000000001`; re-run `npm run seed:demo-run`; restart **both** Nest and Next (proxy now sends tenant header). |
| No case after eligibility | Outcome must be ELIGIBLE/BYPASSED; patient must be one of the four demo EIDs |
| No auto ERA after ACK | `DEMO_RUN_ENABLED=true`; case has `demoRun.profileKey` in overrideReason |
| “No denial case yet” | Recon has not created/persisted denial — check `/reconciliation` for variance; underpay may not always route to appeal depending on agent |
| **No Eligibility result exists for this Visit** | Set `NEXT_PUBLIC_DEMO_RUN_ENABLED=true` and restart Next (routes check-in through demo-run register, which re-runs eligibility on orphan visits). Re-run check-in with the same Emirates ID — no DB cleanup needed. |
| Demo-run API 403 | `DEMO_RUN_ENABLED` not true or `NODE_ENV=production` (demo run disabled in prod) |
| Wrong tenant | Frontend `NEXT_PUBLIC_TENANT_ID` must be `00000000-0000-4000-8000-000000000001` |

---

## Quick API sanity (optional)

Headers for curl/Postman:

```
x-tenant-id: 00000000-0000-4000-8000-000000000001
x-user-sub: local:recon-demo-reviewer
```

| Endpoint | Purpose |
|----------|---------|
| `GET /api/v1/demo-run/work-queue` | Same rows as live work queue tab |
| `GET /api/v1/demo-run/cases/:id/agent-timeline` | AgentDecision list |
| `GET /api/v1/demo-run/cases/:id/denial-context` | Denial panel data |
| `POST /api/v1/denials/:id/resolve` `{ "outcome": "won" }` | Simulated payer appeal response |

---

## Related docs

- [`README.md`](./README.md) — architecture, agent-first principle, denial two-response model
- [`profiles/demo-patient-profiles.ts`](./profiles/demo-patient-profiles.ts) — source of truth for clinical + ERA knob facts
