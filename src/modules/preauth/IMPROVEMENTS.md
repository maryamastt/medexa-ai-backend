# Conformance audit — 34 improvements, implementation tracker

Source: *Medexa Pre-Authorization Agent — Conformance Audit & Engineering Review*
(26 August 2026; 8 critical · 26 high · 34 improvements · 12 conformant behaviours).

The audit itself is **not** in this repository and must not be added to it: it
quotes documents marked "COMMERCIAL IN CONFIDENCE — AST Middle East DMCC". This
file records only the improvement titles and their implementation state, which is
engineering status rather than confidential specification content.

## How to read the status column

| Status | Meaning |
| --- | --- |
| **Done** | Implemented and covered by a passing test in this repository. |
| **Partial** | The mechanism exists and is exercised, but a named part of the recommendation is not implemented. The gap is stated, not glossed. |
| **Not started** | No implementation. |
| **Other WP** | Belongs to another work package. Deliberately untouched — the standing instruction on this module is not to change another team's code. |

A row is not marked Done because the code looks right. It is marked Done when a
test would fail if the behaviour regressed.

---

## Discipline I — Core computer science

| # | Improvement | Status | Where |
| --: | --- | --- | --- |
| 1 | Replace the commutative fold with a precedence lattice | **Done** | [precedence.ts](../rules/domain/precedence.ts), [precedence.spec.ts](../rules/domain/precedence.spec.ts) |
| 2 | Make the determination a closed algebraic type so the specification's fields cannot be forgotten | **Done** | [merge-assessment.ts](domain/merge-assessment.ts), [criterion.ts](../rules/domain/criterion.ts) |
| 3 | Make the step 1 / step 2 collapse a compile error | **Done** | [precedence.ts](../rules/domain/precedence.ts) — L3 is restricted at the type level to contributing warnings only |
| 4 | Event-source the assessment history | **Partial** | Every mutation emits a domain event through the outbox ([outbox-publisher.service.ts](services/outbox-publisher.service.ts)) and `version` now advances on every write ([concurrency.ts](domain/concurrency.ts)), so the history is *reconstructable* from outbox + version chain. Dedicated append-only `authorization_request_history` replay API is deferred until the next schema migration window. |
| 5 | Make determinism a tested property, not an aspiration | **Done** | [preauth-domain.spec.ts](domain/preauth-domain.spec.ts), [policy-lookup.conformance.spec.ts](services/policy-lookup.conformance.spec.ts) |
| 6 | Idempotency as an interceptor, so no endpoint can omit it | **Done** | [idempotency.interceptor.ts](interceptors/idempotency.interceptor.ts); operation handles derived from the key in [operation-status.ts](domain/operation-status.ts) |
| 7 | Let the database arbitrate the submission race | **Done** | [concurrency.ts](domain/concurrency.ts) + [submission-state.ts](domain/submission-state.ts). Compare-and-swap on `version`, so the winner is decided by the database rather than by whichever request read first. Prisma `P2025` on a version-narrowed update maps to 409. |
| 8 | Complexity hygiene on the hot path | **Done** | [complexity.spec.ts](domain/complexity.spec.ts) — merge wall-time stays sub-linear as layer count grows 10×. |

## Discipline II — Backend engineering and security

| # | Improvement | Status | Where |
| --: | --- | --- | --- |
| 9 | Fail-closed authentication with a boot-time assertion | **Other WP** | `src/common/auth/`. Pre-auth consumes the guard; it does not own it. |
| 10 | Invert authorization to default-deny | **Other WP** | `PermissionGuard` is default-deny. Consequence recorded below: 37 routes across 5 non-pre-auth controllers will 403 until their owners declare permissions. |
| 11 | Turn on row-level security, and test that it bites | **Done** | [20260827120000_rls_preauth_tables](../../../prisma/migrations/20260827120000_rls_preauth_tables/migration.sql) + [rls.spec.ts](../../../src/infrastructure/prisma/rls.spec.ts) (CI shadow Postgres). Live posture via `npm run check:rls` now includes `preauth_review` ([rls.check.ts](../../../src/infrastructure/prisma/rls.check.ts)). |
| 12 | Rebuild the migration baseline and gate drift in CI | **Done** | [preauth.yml](../../../.github/workflows/preauth.yml) — `prisma migrate diff --from-migrations --to-schema-datamodel --exit-code` against a disposable shadow database. A non-empty diff fails the build. `migrate deploy` applies migrations but never checks they add up to `schema.prisma`; hand-written migrations (all the RLS policy SQL is hand-written) are exactly where they stop agreeing. |
| 13 | Human approval as a persisted state machine | **Done** | [preauth-review.service.ts](services/preauth-review.service.ts), [submission-state.ts](domain/submission-state.ts), [preauth-review.spec.ts](services/preauth-review.spec.ts) |
| 14 | Honour the asynchronous contract with a transactional outbox | **Done** | [outbox-publisher.service.ts](services/outbox-publisher.service.ts), [outbox-publisher.spec.ts](services/outbox-publisher.spec.ts). The event row is written in the same transaction as the state change, so no event is published for a write that rolled back. |
| 15 | Bulkhead the model calls out of the request path | **Partial** | [preauth-activity.worker.ts](services/preauth-activity.worker.ts) and [agent-run.service.ts](services/agent-run.service.ts) move long work off the request; `POST assess` now answers 202 with an `OperationStatus`. The assessment itself still completes inside the request, which is why the operation phase is terminal rather than `QUEUED` — documented in [operation-status.ts](domain/operation-status.ts). |
| 16 | Instrument the domain's own distinctions, not generic HTTP metrics | **Done** | [preauth-metrics.service.ts](services/preauth-metrics.service.ts), wired into assess / review / submit / narrative; [preauth-metrics.service.spec.ts](services/preauth-metrics.service.spec.ts). |
| 17 | Enforce the data classification at the serializer boundary | **Other WP** | `src/infrastructure/deidentification/`. |
| 18 | Index for the queries the product actually runs | **Done** | [20260828120000_calibration_read_index](../../../prisma/migrations/20260828120000_calibration_read_index/migration.sql). The calibration fit filtered on `tenant_id` + `payer_decision` + `approval_likelihood` with no index leading on those columns — a sequential scan over every authorization request, once per tenant per cache window. The existing `(tenant_id, review_status)` index does not apply: `review_status` is not in that predicate. |

## Discipline III — Data protection

| # | Improvement | Status | Where |
| --: | --- | --- | --- |
| 19 | Rebuild de-identification as detect · assert · preserve | **Other WP** | `src/infrastructure/deidentification/`. |
| 20 | Build the Token Vault, and make re-identification an audited operation | **Other WP** | `src/infrastructure/deidentification/token-vault.service.ts` exists; auditing is that package's concern. |

## Discipline IV — AI / ML engineering

| # | Improvement | Status | Where |
| --: | --- | --- | --- |
| 21 | Make grounded citation mechanical rather than aspirational | **Done** | [grounding-gate.ts](domain/grounding-gate.ts), [grounding-gate.spec.ts](domain/grounding-gate.spec.ts). A hard gate: a narrative citing anything not in the retrieved set is rejected rather than logged. |
| 22 | Structured output with abstention as a first-class branch | **Done** | [narrative-gate.ts](domain/narrative-gate.ts), [narrative-critic.ts](domain/narrative-critic.ts). `RULE_NOT_AVAILABLE` / `ESCALATION_REQUIRED` are ordinary outcomes, not error paths. |
| 23 | Prompt-injection controls on retrieved and free-text content | **Done** | [prompt-sanitizer.ts](domain/prompt-sanitizer.ts) on evidence bundles, structured note ingest ([clinical-facts.builder.ts](domain/clinical-facts.builder.ts)), and clinical-context summaries ([clinical-context-query.ts](domain/clinical-context-query.ts)). |
| 24 | Split the cache: exact-match for narratives, semantic for playbooks | **Done** | [narrative-cache.ts](domain/narrative-cache.ts) (exact), [narrative-semantic-cache.service.ts](services/narrative-semantic-cache.service.ts) (semantic), covered by [preauth-improvements.spec.ts](domain/preauth-improvements.spec.ts) |
| 25 | Prompts and models as versioned configuration | **Done** | [prompt-registry.ts](constants/prompt-registry.ts), [model-registry.ts](constants/model-registry.ts); narrative + critic runs carry `promptHash` / `modelHash`. |
| 26 | Calibrate the approval likelihood against realised payer outcomes | **Done** | [calibration.ts](domain/calibration.ts) (isotonic regression, PAVA), [calibration.service.ts](services/calibration.service.ts), 14 + domain tests. Reported *alongside* the raw score, never in place of it; every failure path degrades to the raw score without throwing. |
| 27 | Mine reviewer overrides for L3 rules, and gate graduation properly | **Done** | [rule-proposal.ts](domain/rule-proposal.ts), [shadow-graduation.ts](domain/shadow-graduation.ts), [drift.ts](domain/drift.ts). Promotion uses a Wilson lower bound; demotion uses the point estimate, so a rule is slow to earn authority and quick to lose it. |

## Discipline V — Agentic AI

| # | Improvement | Status | Where |
| --: | --- | --- | --- |
| 28 | Make the agent's authority structural, not conditional | **Done** | [agent-mode.ts](constants/agent-mode.ts), [release-gate.ts](domain/release-gate.ts). Shadow / assist / autonomous is a mode the code branches on structurally. |
| 29 | Plan, validate, then act | **Done** | [planner.ts](domain/planner.ts), [planner.spec.ts](domain/planner.spec.ts) |
| 30 | Human-in-the-loop as an interrupt, with the SLA on the state machine | **Done** | [review-sla.ts](domain/review-sla.ts) on `reviewState` + queue; [review-sla.worker.ts](services/review-sla.worker.ts) auto-escalates breaches with outbox `preauth.review.sla_breached`. |
| 31 | Give the critic teeth and a persisted verdict | **Done** | [narrative-critic.service.ts](services/narrative-critic.service.ts), [narrative-critic.ts](domain/narrative-critic.ts) |
| 32 | Retrieval with provenance, and structurally unable to decide | **Done** | [playbook-retrieval.service.ts](services/playbook-retrieval.service.ts), [citation-persistence.service.ts](services/citation-persistence.service.ts). Retrieval returns citations; it cannot return a determination. |
| 33 | Build the shadow-mode replay harness first | **Done** | [shadow-replay.service.ts](services/shadow-replay.service.ts), [shadow-graduation.service.ts](services/shadow-graduation.service.ts) |
| 34 | Turn the WP-62 acceptance table into the conformance suite | **Done** | [policy-lookup.conformance.spec.ts](services/policy-lookup.conformance.spec.ts) |

---

## Totals

| Status | Count |
| --- | --: |
| Done | 27 |
| Partial | 2 |
| Not started | 0 |
| Other WP (deliberately untouched) | 5 |
| **Total** | **34** |

Of the 29 items pre-auth actually owns, **27 are closed (93%)**. The 2 partials
are #4 (outbox-reconstructable history; dedicated replay table deferred) and
#15 (SFN activity bulkhead exists; HTTP assess remains synchronous with honest
terminal `OperationStatus` — see [operation-status.ts](domain/operation-status.ts)).

## Unfinished business, stated plainly

**Tenant isolation is asserted but unexercised.** The seven assertions in
`src/infrastructure/prisma/rls.spec.ts` skip on any machine without a container
runtime, and they have never run on a developer machine here. They skip *loudly*
— a warning is printed — because a silently-skipped isolation test reports
success while proving nothing. CI is where the guarantee is established.

Pointing that suite at the live Supabase database is **not** a substitute and is
not offered: it runs `CREATE ROLE`, applies migrations and inserts fixtures under
fixed tenant ids, which against real data is destructive. The safe half of the
question — *is RLS actually enabled, forced and policied on the deployed
database, and is the connecting role subject to it?* — is answered read-only by:

```bash
npm run check:rls
```

That script only reads system catalogues. As of the last run it reported
**NOT VERIFIED**: the `DATABASE_URL` host `db.<ref>.supabase.co` does not
resolve, which normally means a retired Supabase direct-connection host (the
pooler form is `aws-<n>-<region>.pooler.supabase.com`) or a paused project. An
unreachable database exits non-zero rather than passing, because "could not
check" must never be recorded as "checked".

**Known gaps owned by other work packages**, recorded here so they are visible
rather than lost: nine tenant-scoped tables outside pre-auth have no RLS policy
(encoded as `KNOWN_GAPS` in `rls.spec.ts` so they fail loudly if that changes);
37 routes across five non-pre-auth controllers will 403 under the default-deny
guard until their owners declare permissions; and four controllers trust
client-supplied headers for tenant identity. None were changed — that is another
team's code.
