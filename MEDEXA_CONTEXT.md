# Medexa — Fixed Project Context

**Last refreshed:** 2026-07-30  
**Sources:** `2026-07-29-conversations.zip` (ChatGPT export “Documentation PDFs”), [ijaza-fe.vercel.app](https://ijaza-fe.vercel.app/), Medexa RCM Co-Pilot Overview PDF, current Django backend in `medexa-main/`, prior Cursor chats.

This file is the canonical product/engineering memory for Medexa work in this repo. Prefer it over older conflicting notes.

---

## 1. What Medexa Is

Medexa is an **AI healthcare co-pilot**, not a replacement HIS/EMR/RCM system.

### Product positioning (authoritative for this repo)

From **Medexa RCM Co-Pilot Overview** + live UI:

- **Market:** GCC / UAE first (DHA, eClaimLink/DHPO); Saudi path via NPHIES later.
- **Role:** Thin AI layer on top of existing HIS/EMR/RCM — records stay in customer systems; Medexa automates claim-prep work.
- **Promise:** Every encounter → payer-ready claim.
- **Vendor:** AST Middle East DMCC ([ijaza-fe.vercel.app](https://ijaza-fe.vercel.app/)).
- **Live demo frontend:** https://ijaza-fe.vercel.app/ (Next.js mock; Cognito-style demo login).

### Two historical product tracks in the zip (do not confuse)

| Track | Focus | Relevance to *this* backend |
|-------|--------|------------------------------|
| **A — UAE/GCC RCM Co-Pilot** | Ambient encounter → eligibility → pre-auth → submission → reconcile → appeals; 5 agents; DHPO/NPHIES | **Primary** — matches ijaza-fe |
| **B — US therapy Clinician Copilot / Support chatbot** | SOAP, CPT 8-minute rule, Medicare, support RAG chatbot, FastAPI router agents | Secondary / parallel docs — do **not** drive Django schema for ijaza |

**For `medexa-main` Django work: Track A + ijaza-fe only.**

---

## 2. Live Frontend Map (ijaza-fe)

Public entry: login marketing card shows sample claim **CLM-1042 · Fatima Al Mansouri · Daman**, payment likelihood, pipeline Eligibility → Pre-Auth → Submit → Settle.

### Auth
- Demo emails: `demo@medexa.com` (Reviewer), `admin@medexa.com` (Admin).
- Signup is demo-only (no real account persistence on FE).

### Two modules
1. **Clinical / New Encounter** (`/new-medexa`) — ambient scribe, transcript, live ICD/CPT, clinician attestation.
2. **Claims workspace** (`/home`, inbox, claims, pipeline, agents, rules, payers, trust, denials, analytics, admin).

### Five AI agents (product)
1. Eligibility  
2. Pre-Authorization  
3. Claim Submission  
4. Reconciliation  
5. Denial Appeals  

### Trust model
Shadow → Assist → Autonomous per **agent × payer** (Trust Graduation). Humans remain in the loop; divergences feed learned rules.

### Demo payers
Daman, ENAYA, Sukoon, NEXTCARE, Neuron.

---

## 3. End-to-End Business Flow

```text
Patient registered (org + facility + coverage/payer)
  → Encounter starts (ambient transcript)
  → Clinical facts + Proposed ICD/CPT (with evidence times)
  → Clinician attests codes
  → Claim generated from attested encounter
  → Eligibility Agent
  → Pre-Auth Agent
  → Human review (accept / override / escalate)
  → Divergence if disagree → optional learned Rule
  → [Phase 2] Submission (DHPO/eClaimLink) → Payer → Reconciliation / Appeals
```

**Phase 1 scope (this backend):** outpatient encounter → claim prep through eligibility + pre-auth + human feedback.  
**Not Phase 1:** submission, remittance, denials, inpatient DRG.

---

## 4. Backend Status (`medexa-main`)

| Item | Status |
|------|--------|
| Stack | Django 5 + DRF + Spectacular Swagger |
| Exposed APIs | **Phase 1 nested surface** under `/api/` (org→facility→patient, patient→encounter→claim, claim agents) |
| Auth | Cognito JWT Bearer (when configured); optional open until Cognito set |
| Data store **today** | **SQLite** `db.sqlite3` (local) |
| Target store | **PostgreSQL** + **pgvector** for RAG embeddings |
| DynamoDB | **Not** for core RCM entities |

Swagger: `http://127.0.0.1:8000/api/docs/`  
OpenAPI (Postman): `http://127.0.0.1:8000/api/schema/`

### API contracts (ijaza-aligned, nested)
- `POST /api/organization/` — clinic tenant  
- `POST /api/organization/{id}/facility/` — site under org  
- `POST /api/organization/{id}/facility/{id}/patient/` — patient; optional `payer_code` / coverage  
- `POST /api/patient/{id}/encounter/` — transcript + ICD10/CPT as ProposedCode  
- `POST .../encounter/{id}/attest/` → `.../generate-claim/` → `/api/claim/{id}/eligibility/run/`

Frontend still mostly **mock**; must wire `NEXT_PUBLIC_API_BASE_URL=http://127.0.0.1:8000/api` + Bearer token (see `FRONTEND_INTEGRATION.md`).

---

## 5. Database Decision (fixed)

**Use PostgreSQL for all transactional Medexa data.**  
**Use pgvector (same Postgres) for RAG chunks.**  
**Do not use DynamoDB** as the system of record for patients/claims/rules/reviews (joins, status history, audit, rules evaluation, and dashboards need relational SQL).

---

## 6. Best Schema Map (canonical)

### Must have (Phase 1)
```text
Organization, Facility, UserProfile
Payer (= insurance company), Patient, Coverage
Encounter, EncounterSession, ClinicalFact, ProposedCode, AttestedCode
Claim, ClaimLine, ClaimStatusHistory
Agent, AgentRun, AgentDecision, HumanReview, Divergence, TrustGraduation
EligibilityCheck, PreAuthRequest
Rule, RuleCitation
KnowledgeDocument, EmbeddingChunk
Document, AuditEvent
```

### Claim fields needed for `/home` fidelity
Add if missing: `procedure_summary`, `sla_due_at`, `assigned_to`.

### Phase 2 only
Stay (inpatient), ClaimSubmission, Remittance, Denial, Appeal, analytics rollups.

### Relationships (short)
```text
Org → Facility → Patient → Coverage → Payer
Patient → Encounter → ProposedCode/AttestedCode → Claim → ClaimLine
Claim → AgentRun → AgentDecision → HumanReview → Divergence → Rule
KnowledgeDocument → EmbeddingChunk (pgvector)
```

Insurance company = **`Payer` table**, not a free-text field on patient.

---

## 7. AI / Learning Strategy (fixed)

1. **Now:** Rules engine + RAG + private LLM for *explanation* only (not fine-tuned decisions).  
2. **Shadow mode** + HumanReview + Divergence → learned rules.  
3. **Fine-tune later** after ~1,000+ reviewed decisions with payer outcomes.  
4. Synthetic rule-grounded data OK for pipeline tests; real outcomes win for production fine-tuning.

---

## 8. Zip Export Takeaways

The zip is mostly a long ChatGPT thread that produced:
- Support-agent RAG PDFs (product overview, getting started, patient mgmt, SOAP, billing, FAQ, admin, AI guide)
- Architecture images (pipeline, AWS stack, UAE/KSA flows)
- Implementation plan for a **FastAPI multi-agent support chatbot** (Track B)
- Strong GCC pivot notes: NPHIES, pre-auth, eligibility, region rule packs (UAE vs Saudi)

Use Track B docs as **RAG content sources** later; use Track A + ijaza for **product + Django backend**.

---

## 9. Working Rules for Future Chats

1. Target frontend = **ijaza-fe.vercel.app** only (not Desktop `medexa-frontend` `/sessions` API).  
2. Phase 1 HTTP surface = **nested domain APIs** under `/api/` (not flat `/api/v1/` four-resource-only).  
3. Prefer Postgres + pgvector; no DynamoDB for core schema.  
4. Encounter-first, then claim; agents cite rules; audit everything.  
5. Phase 2 submission/denials/inpatient stay out of MVP APIs.

---

## 10. Key Links & Paths

| Resource | Path / URL |
|----------|------------|
| Live FE | https://ijaza-fe.vercel.app/ |
| Backend | `C:\Users\AST User\Desktop\Rafay\medexa-main` |
| FE wiring notes | `FRONTEND_INTEGRATION.md` |
| Schema notes | `SCHEMA.md` |
| Zip extract (temp) | `.tmp-conversations/` |
| RCM overview PDF | `.tmp-conversations/.../Medexa_-_RCM_Co-Pilot_Overview__1_.pdf` |
