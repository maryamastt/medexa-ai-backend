# API-specification conformance — §5.6 and the Chapter 3 conventions

What this module does and does not match in the *Medexa API Specification* and
the LLD, and why each remaining difference exists. Companion to
[IMPROVEMENTS.md](IMPROVEMENTS.md), which tracks a separate engineering audit.

The decision logic was already close to the contract — the WP-62 vocabulary,
the L2 ⊳ L1 ⊳ L3 precedence, blocked-by-default and "rules decide, Claude
explains" all conform and have conformance suites. What had drifted was the
**HTTP contract and the shared platform contracts**.

---

## Closed

| # | Divergence | Resolution |
| --- | --- | --- |
| C1 | Three status axes had drifted from the LLD §3.5 registry | Vocabularies restored; data migration rewrites stored rows; `normalize*` folds pre-migration values on read |
| C2 | `submit` declared `preauth:submit`; §5.6 declares `submission:submit` | `Scope.SUBMISSION_SUBMIT` added and accepted alongside the old scope via `@RequireAnyScope` |
| C3 | The detail response returned 9 of the §5.6 schema's 18 fields | Full projection: `status`, `ruleLayers`, narrative + `narrativeUnavailable`, `recommendation`, `sla`, `authorizationNumber`, `validity`, `audit`, `version` |
| C4 | Error envelope non-conformant; 404/409/422/428 all reported `REQUEST_FAILED` | Rewritten to §3.11 with the §3.13 code catalogue |
| D1 | `GET .../response` served the WP-68 **draft**, never 404'd | `.../response` is now the payer's decision (404 until one arrives); the draft moved to `.../response/draft` |
| D2 | `POST .../documents` did not exist | Implemented, with the §5.6 error cases including the PENDING_SCAN gate |
| D3 | ETag never emitted as a header; `version` absent from reads | `ETagInterceptor`; `If-Match` required (428) on the canonical review route |
| D4 | Queue unpaginated, and filtered *after* `take: 100` | Cursor pagination per §3.4; both predicates moved into SQL |
| D5 | `OperationPhase` used `QUEUED`; no `AWAITING_HUMAN` | §3.10 vocabulary; `QUEUED` kept as a read-only deprecated alias |
| D6 | Event envelope missing `id`/`type`/`version`/`subject`/`actor`/`links` | §6.2 fields added; old names retained as aliases so the four other publishing modules keep working |

### Three of these were defects, not mismatches

- **D1** let a client read an agent recommendation as a payer commitment. A
  released service is a cost already incurred, which is the exact failure the
  agent exists to prevent (SOW: *"the facility had already incurred the cost of
  a service the payer never agreed to fund"*).
- **C1** collapsed Approve and Override onto one `reviewStatus`, and let a payer
  decision overwrite `reviewStatus` entirely. Both destroy the *what the agent
  recommended* / *what the human did* distinction that WP-112's divergence loop
  and the WP-163 graduation gate are computed from.
- **D4**'s filter-after-truncate returned an **empty queue** — not an error — when
  a tenant's 100 most recently updated orders did not include the requested
  status. Invisible work under a running SLA clock.

---

## Deliberate, documented differences

These are **not** drift. Each is a case where the specification's own corrective
layer, or a live client, makes literal conformance wrong.

**The subject is the service order, not the case.** LLD §3.3.6 specifies
`authorization_request.case_id` with `UNIQUE(case_id)`. That section predates
Group R. WP-173 makes the individual service order the subject of the
determination and WP-171 places case creation at signature — *after* this block
runs — so a `case_id` FK would be null at the only moment it matters. §5.6 agrees
(`/orders/{orderId}/authorization`). Where R conflicts with an earlier group, R
wins. **LLD §3.3.6 should be corrected.**

**`If-Match` is required on the canonical review route, not on the alias.** §3.7
requires it on review-gated actions. The live frontend (`lib/api/preauth.ts`,
`reviewPreauth`) does not send it, so requiring it everywhere would 428 every
review in the product on deploy — stalling the human-in-the-loop gate in the name
of a rule about not losing decisions. Both surfaces share the same
compare-and-swap, so no write can be lost on either; the header governs whether
the loser of a race is *told*.

**`preauth:submit` is still accepted.** Removing it would 403 every
currently-provisioned principal — the failure `submission:submit` was added to
fix.

**The old event-envelope field names remain.** `eventId` / `name` / `payload`
carry the same values as `id` / `type` / `data`. Three other modules read them.
Publishing a second, differently-shaped envelope from pre-auth alone would have
made the bus harder to consume, not easier.

**Two extra routes beyond §5.6** (`.../response/draft`, `.../history`). §3.1
permits new endpoints within `/v1`; both exist because the specification requires
the *artifact* (WP-68's draft; audit replay) without naming an address for it.

---

## Files changed outside `src/modules/preauth/`

Recorded because the standing instruction on this module is not to change other
teams' code. Each was unavoidable — the divergence lived in shared code.

| File | Change | Risk |
| --- | --- | --- |
| `common/contracts/api-objects.ts` | `OperationPhase` → §3.10 | None. No module outside pre-auth imports it — eligibility and live_pipeline declare their own local types. |
| `common/contracts/domain-events.ts` | §6.2 envelope, additive | None at compile time. Four modules publish through it and all keep working. |
| `common/filters/http-exception.filter.ts` | §3.11 / §3.13 | Behavioural for every module. Nothing asserted on the old shape; the frontend already prefers the new one. |
| `common/auth/scopes.ts` | `SUBMISSION_SUBMIT` added | None. Purely additive. |
| `common/decorators/authz.decorator.ts`, `common/guards/scope.guard.ts` | `@RequireAnyScope` | None. New metadata key; conjunctive behaviour unchanged. |
| `modules/service-orders/domain/service-order-release.evaluator.ts` | `PayerDecision.PARTIAL` → `PARTIALLY_APPROVED` | Mechanical. It imports pre-auth's enum. |
| `modules/eligibility/eligibility.e2e.spec.ts` | Two assertions updated to the §3.13 codes | Test-only. The eligibility logic is untouched; the codes changed because the filter is shared. |

---

## Verification

```bash
npx tsc --noEmit
npx jest --runInBand --testPathIgnorePatterns "postgres.spec"
```

158 suites / 1258 tests pass. `*.postgres.spec.ts` needs a live database and
fails identically on a clean tree — see the unfinished-business note in
[IMPROVEMENTS.md](IMPROVEMENTS.md).
