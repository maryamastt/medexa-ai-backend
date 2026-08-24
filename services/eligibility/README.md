# Medexa Eligibility Service — Phase 1

Backend-only Node.js + TypeScript parity scaffold for the current Django Eligibility engine.

## Goal

Port and prove the pure deterministic decision logic before any AWS/database/orchestration migration. The existing Django implementation remains the reference implementation.

## Included

- canonical TypeScript Eligibility types
- four deterministic checks
- canonical outcome resolver
- readiness score
- benefit null-semantics helper
- application boundary interfaces
- machine-readable parity fixture
- focused tests
- source audit and known gaps

## Django -> TypeScript mapping

| Current Django | Phase-1 TypeScript |
|---|---|
| `_checks(...)` | `EligibilityEngine.runChecks(...)` |
| `_deterministic_outcome(...)` | `EligibilityEngine.resolveOutcome(...)` |
| `_score(...)` | `calculateReadinessScore(...)` |
| benefit persistence null behavior | `buildBenefitSnapshot(...)` |
| payer lookup call site | `EligibilityPayerAdapter` interface |
| result/operation API shape | `EligibilityResultContract` / `EligibilityOperationContract` |

## Intended repo location

```text
C:\Users\DELL\medexa-ai-backend\services\eligibility
```

Do **not** replace `apps/eligibility` yet.

## Local validation

```powershell
cd C:\Users\DELL\medexa-ai-backend\services\eligibility
npm install
npm test
npm run typecheck
```

## Phase-1 parity gate

```text
same canonical visit + payer input
            |
            +--> current Django engine
            |
            +--> TypeScript EligibilityEngine
                         |
                         v
                  same four checks
                  same outcome
                  same readiness
```

AWS orchestration and database migration should begin only after this parity gate passes.
