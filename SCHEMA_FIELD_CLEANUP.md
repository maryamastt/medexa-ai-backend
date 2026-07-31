# Schema field cleanup inventory

Inventory of fields/tables that are **candidates to remove**, plus fields that are **still used** but redundant or poorly shaped.  
Scope: Medexa Django Phase 1 RCM backend (`apps/*` models).  
Date: 2026-07-31.

**Legend**

| Priority | Meaning |
|----------|---------|
| P0 | Safe to remove from DB now; does not break agent/eligibility/preauth logic (keep API method fields if FE needs names) |
| P1 | Unused by runtime logic; remove when FE/admin confirmed |
| P2 | Used today but redundant / better redesign later |
| Keep | Needed; listed only for clarity |

---

## A. Remove from schema (unused or legacy-empty)

### A1. Rule-cite legacy storage — P0

Writers no longer populate these. Rule PASS/FAIL SSOT = `rule_citations`.  
API may still expose `cited_rule_ids` / `cited_rules` as **SerializerMethodField** derived from citations.

| Table | Field / object | Notes |
|-------|----------------|--------|
| `eligibility_checks` | `cited_rule_ids` | JSON left `[]` on new runs |
| `preauth_requests` | `cited_rule_ids` | Same |
| `agent_decision_rules` | M2M table for `AgentDecision.cited_rules` | Empty on new runs |

### A2. Claim dashboard / denormalized scores — P0 / P1

Not on `ClaimSerializer`; not written by eligibility/preauth/agent runs. Admin may show some.

| Table | Field |
|-------|--------|
| `claims` | `pipeline_stage` |
| `claims` | `journey_percent` |
| `claims` | `agent_recommendation` |
| `claims` | `recommendation_score` |
| `claims` | `governing_rule_code` |
| `claims` | `data_completeness_score` |
| `claims` | `payment_likelihood` |
| `claims` | `denial_likelihood` |
| `claims` | `avg_payer_response_minutes` |
| `claims` | `risk_flags` |
| `claims` | `improvement_levers` |

Optional keep for product later: `sla_due_at`, `assigned_to` (workflow), `procedure_summary`.

### A3. Payer rollup metrics — P0

Never updated by app logic; belong in analytics if needed.

| Table | Field |
|-------|--------|
| `payers` | `claims_last_7d` |
| `payers` | `approval_rate` |
| `payers` | `denial_rate` |
| `payers` | `inpatient_share` |

### A4. Agent ops metrics on catalog row — P0

Never updated by app logic; belong in analytics / TrustGraduation.

| Table | Field |
|-------|--------|
| `agents` | `requests_per_min` |
| `agents` | `error_rate` |
| `agents` | `latency_ms` |
| `agents` | `uptime_percent` |
| `agents` | `human_agreement_rate` |
| `agents` | `escalation_rate` |
| `agents` | `decisions_count` |

### A5. Never-written decision helpers — P0

| Table | Field | Notes |
|-------|--------|--------|
| `agent_decisions` | `governing_rule_code` | Never set in views |
| `agent_decisions` | `cited_chunks` M2M (`agent_decision_chunks`) | Unused until RAG wired into decisions |

### A6. Non-UAE / unused status leftovers — P1

| Table | Field | Notes |
|-------|--------|--------|
| `encounters` | `nphies_status` | KSA remnant |
| `preauth_requests` | `nphies_status` | KSA remnant |
| `preauth_requests` | `dhpo_status` | Unused today (placeholder OK to keep if Phase 2 soon) |
| `eligibility_checks` | `dhpo_reference` | Unused today (same) |
| `preauth_requests` | `external_ref` | Unused today |

### A7. Whole tables unused by Phase 1 OP agent path — P1

Removing requires confirming no FE/admin dependency.

| Table | Model | Notes |
|-------|--------|--------|
| `stays` | `Stay` | Inpatient; not on Phase 1 OP path |
| `inbox_items` | `InboxItem` | Work queue; not driven by current agent runs |

Phase 2 stubs (`claim_submissions`, `remittances`, `denials`, …) are intentional placeholders — **do not remove** unless product drops Phase 2 scaffolding.

---

## B. Used today but redundant / can be improved

### B1. Duplicated agent outcome (check ↔ decision) — P2

Both written on every eligibility/preauth run with the same meaning.

| Domain table | AgentDecision | Improvement |
|--------------|---------------|-------------|
| `result` | `decision` | Keep domain table as product artifact; make `AgentDecision` thin (decision + link only) **or** derive domain row from decision |
| `confidence_score` | `confidence_score` | Store once |
| `explanation` | `reasoning_text` | Rename to one field name across stack |
| `missing_information` | `missing_info` | Same list, two names |
| `risk_flags` (preauth) | `risk_flags` | Store once |
| `approval_likelihood` (preauth) | `approval_likelihood` | Store once (prefer domain preauth table) |

**Do not remove blindly** — HumanReview / Divergence hang off `AgentDecision`. Redesign first, then drop copies.

### B2. Rule model overlap — P2

| Fields | Issue | Improvement |
|--------|--------|-------------|
| `is_active` + `status` | Both gate “live” rules; loader uses `status=active` | Prefer `status` only; derive `is_active` or drop it |
| `source_divergence` on `Rule` + `learned_rule` on `Divergence` | Circular FK | Keep one direction only |
| `scenario_key` on both Rule and Divergence | Duplicated fingerprint | Canonical on Divergence; Rule copies at create is OK if documented |

### B3. Claim line coding — P2

| Field | Issue | Improvement |
|-------|--------|-------------|
| `claim_lines.icd_codes` (JSON) | Unstructured; hard to scrub/index | Child table or array of structured ICD rows + modifiers |
| `claim_lines.cpt_code` scalar | Fine for MVP | Add modifiers / units when eClaim scrubbing lands |

### B4. Timestamps — P2

| Fields | Issue | Improvement |
|--------|--------|-------------|
| `eligibility_checks.checked_at` + `created_at` | Near-duplicate | Drop `checked_at`; use `created_at` |
| `preauth_requests.checked_at` + `created_at` | Same | Same |

### B5. Audit flexibility vs integrity — P2

| Field | Issue | Improvement |
|-------|--------|-------------|
| `audit_events.claim_id` (string) | Often claim_number, not FK | FK to `claims` (nullable) + keep string for display if needed |
| `audit_events.entity_id` (string) | Untyped | Acceptable for append-only log; document convention |

### B6. RAG embedding storage — P2

| Field | Issue | Improvement |
|-------|--------|-------------|
| `embedding_chunks.embedding` (JSON) | Not vector-indexed | `pgvector` / dedicated vector store when RAG search is real |

### B7. Documents vs rule `required_documents` — P2

| Area | Issue | Improvement |
|------|--------|-------------|
| `documents.kind` / `title` matched as strings in evaluator | Fragile | Link required-doc keys to enum/`DocKind` or a checklist table per claim/run |

### B8. Organization denormalization — P2 (acceptable)

`organization_id` repeated on Encounter, Claim, Document, Denial, etc. Common for multi-tenant queries — **keep** unless you introduce a strict “derive from patient” rule and accept join cost.

### B9. Claim status enum mix — P2

`Claim.status` includes Phase 1 (`eligibility_*`, `preauth_*`) and Phase 2 (`submitted`, `settled`, `denied`). Fine as one enum; alternatively split `lifecycle_stage` later. **Not a field to delete.**

---

## C. Explicitly keep (not cleanup targets)

| Area | Why |
|------|-----|
| `rule_citations` | Claim Room rule PASS/FAIL SSOT |
| `AgentRun` / `AgentDecision` core outcome fields | Review + divergence loop |
| `EligibilityCheck` / `PreAuthRequest` domain fields (`coverage`, `required_documents`, …) | Per-agent artifacts |
| `rules` versioning (`status`, `effective_*`, `superseded_by`) | Publish/retire |
| Learned fields (`scenario_key`, `support_count`) | Threshold learning |
| `HumanReview`, `Divergence` | Trust loop |

---

## D. Suggested removal order

1. **P0 cite legacy:** drop `cited_rule_ids` columns + `cited_rules` M2M (keep serializer method fields).  
2. **P0 Claim/Payer/Agent metric fields** unused by API.  
3. **P0** `governing_rule_code` on `agent_decisions`; unused `cited_chunks` if RAG not shipping.  
4. **P1** `nphies_status`; then `stays` / `inbox_items` if product agrees.  
5. **P2** separate ticket: thin `AgentDecision` vs domain checks; collapse `is_active` vs `status`; break Rule↔Divergence cycle.

---

## E. Out of scope for blind deletion

- Dropping `EligibilityCheck` or `PreAuthRequest` entirely  
- Removing confidence/explanation from both tables without a redesign  
- Phase 2 stub apps’ entire schemas  
- Changing `RuleCitation` shape (already Jira target)
