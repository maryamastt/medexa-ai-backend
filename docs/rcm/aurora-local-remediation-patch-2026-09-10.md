# Local-only Aurora remediation patch - 2026-09-10

This patch continues the existing uncommitted work and the [read-only findings](aurora-readonly-findings-2026-09-10.md). It does not apply a migration or certify current live data. Historical migrations and Prisma schema are unchanged.

The subsequent [2026-09-11 source review](medexa-final-source-review.md) records numeric precision fixes, the standalone authoritative schema gate, transaction-boundary tests, actual startup behavior, and the unavailable real PostgreSQL validation. Its live gates remain blocking; the earlier offline results below are historical evidence for the preceding patch.

## New provenance migration

[20260910180000_provenance_model_invocation_uuid/migration.sql](../../prisma/migrations/20260910180000_provenance_model_invocation_uuid/migration.sql) is a NEW local migration, not historical committed/deployed evidence. Its exact guarded statement is registered in [provenance-uuid-repair.ts](../../src/commands/provenance-uuid-repair.ts) and byte-for-byte source verification includes transaction boundaries, settings, locks and guard.

The only data-shape conversion is:

```sql
ALTER TABLE public.provenance ALTER COLUMN model_invocation_id TYPE UUID USING model_invocation_id::uuid;
```

The migration retains nulls and UUID reference meaning, with no cleanup UPDATE, deletion, NULLIF erasure or identity remapping. It compares row counts, non-null counts and aggregate fingerprints of every logical row before/after; UUID text is normalized only by the type cast. Unsupported base type/default/nullability/domain/identity/generated shape, unknown/invalid values, orphans, cross-tenant references, unproven ownership/visibility, an invalid/non-immediate referenced key or any column dependency blocks conversion. Existing canonical UUID storage returns without conversion.

The guarded path uses transaction-local 5-second lock and 60-second statement timeouts, SHARE on model_invocation_log and ACCESS EXCLUSIVE on provenance. The remediation transaction takes these locks before its first SERIALIZABLE catalog/data snapshot when conversion is requested. The migration repeats shape/authority/dependency/value/reference checks immediately before ALTER while locks are held through commit. A missing-column request that becomes a conversion after an unlocked snapshot fails closed and must retry preflight. All allowlisted statements/source hashes are validated before writes. Index/FK additions follow the proven column conversion; they never authorize a conversion by themselves.

## Complete seed verification coverage

The unchanged manifest has **718 rows, 49 tables and 707 physical columns**. Two additional columns are explicitly required by CHECK dependencies. The inventory is now **1,049 derived contracts**: the original 48, the prior 217 extension contracts, all 19 reported columns, and 765 core prerequisites. The latter contain 41 tables, 539 columns, 41 primary keys, 104 FKs, 23 unique indexes, 12 enums and five CHECKs.

[The coverage registry](../../src/commands/rcm-seed-required-schema.ts) lists exact physical definitions/migration sources. [The prerequisite classifier](../../src/commands/rcm-seed-prerequisites.ts) verifies types, defaults, nullability, domains, identity/generation, keys/FKs/enums/CHECK semantics. Core prerequisites are deliberately verification-only: missing or conflicting core schema remains UNSAFE and needs separately reviewed remediation. No object is omitted to preserve the old count. The coverage spec checks every full-manifest table/column, Prisma uniqueness, baseline FK/PK and applicable CHECK dependencies against explicit contracts.

| Reported column | Exact storage definition | Missing-column rule | Source |
|---|---|---|---|
| `dict_cpt.is_time_based` | `BOOLEAN NOT NULL DEFAULT false` | Nullable or database-defaulted addition; safe parent required | [20260907120000_wp_saif_ambient_reintegration:6](../../prisma/migrations/20260907120000_wp_saif_ambient_reintegration/migration.sql) |
| `prior_auth_policy.status` | `VARCHAR(32) NOT NULL DEFAULT 'ACTIVE'` | Nullable or database-defaulted addition; safe parent required | [0_squashed_baseline:1196](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `scribe_session.session_type` | `VARCHAR(20) NOT NULL` | Authoritative emptiness required | [0_squashed_baseline:826](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `scribe_session.audio_bucket_key` | `VARCHAR(512)` | Nullable or database-defaulted addition; safe parent required | [0_squashed_baseline:830](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `scribe_session.audio_duration_seconds` | `INTEGER` | Nullable or database-defaulted addition; safe parent required | [0_squashed_baseline:831](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `scribe_session.transcript_raw` | `TEXT` | Nullable or database-defaulted addition; safe parent required | [0_squashed_baseline:832](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `scribe_session.transcript_cleaned` | `TEXT` | Nullable or database-defaulted addition; safe parent required | [0_squashed_baseline:833](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `scribe_session.started_at` | `TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP` | Nullable or database-defaulted addition; safe parent required | [0_squashed_baseline:834](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `scribe_session.completed_at` | `TIMESTAMP(3)` | Nullable or database-defaulted addition; safe parent required | [0_squashed_baseline:835](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `scribe_session.created_by` | `VARCHAR(128) NOT NULL DEFAULT ''` | Nullable or database-defaulted addition; safe parent required | [0_squashed_baseline:836](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `scribe_session.updated_by` | `VARCHAR(128) NOT NULL DEFAULT ''` | Nullable or database-defaulted addition; safe parent required | [0_squashed_baseline:837](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `authorization_request.decision_code` | `VARCHAR(64)` | Nullable or database-defaulted addition; safe parent required | [0_squashed_baseline:1103](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `authorization_request.readiness_score` | `INTEGER` | Nullable or database-defaulted addition; safe parent required | [0_squashed_baseline:1104](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `authorization_request.version` | `INTEGER NOT NULL DEFAULT 1` | Nullable or database-defaulted addition; safe parent required | [0_squashed_baseline:1105](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `authorization_request.e_tag` | `UUID NOT NULL` | Authoritative emptiness required | [0_squashed_baseline:1106](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `rule_layer_result.source_register` | `VARCHAR(64) NOT NULL` | Authoritative emptiness required | [0_squashed_baseline:1129](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `rule_layer_result.rule_key` | `VARCHAR(128) NOT NULL` | Authoritative emptiness required | [0_squashed_baseline:1130](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `rule_layer_result.version` | `VARCHAR(32)` | Nullable or database-defaulted addition; safe parent required | [0_squashed_baseline:1131](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `rule_layer_result.inputs_given` | `JSONB` | Nullable or database-defaulted addition; safe parent required | [0_squashed_baseline:1134](../../prisma/migrations/0_squashed_baseline/migration.sql) |

All 19 have existing migration evidence; no extra migration is needed for their definitions. E-tag Prisma uuid() is a client default, not a database default. The four NOT NULL additions without database defaults remain blocked on populated or non-authoritatively visible tables.

## RLS and tenant context

The actual eight-table fixture from the report is tested as missing RLS: effective owner postgres, SELECT allowed, not superuser/BYPASSRLS, enabled=false, forced=false, no policies. Only exact migration-backed ENABLE/FORCE/CREATE POLICY additions are allowed with complete catalog and ownership evidence. Existing matching policies are compliant; ambiguity or policy mismatches remain blockers. No BYPASSRLS grant, policy replacement or RLS disabling is introduced.

After FORCE, global counts that are hidden are unknown, never zero. Catalog postchecks remain distinct from business probes. The seeder's production transaction adapter sets and verifies app.tenant_id transaction-locally, then runs the existing locked global preflight and insert-only workflow. Same-tenant insertion, cross-tenant rejection, rollback and context cleanup have offline policy-double tests. The observed non-BYPASS role still cannot pass the seeder's global identity-visibility gate after FORCE; setting a tenant GUC does not clear that gate.

## Identity preflight findings

The 12 data and four rule flags are covered by focused regressions. Demonstrated local defects were: missing physical fields treated as content mismatches; unavailable parent lookups treated as child conflicts; failed queries lacking distinct probe diagnostics; and unsafe items also appearing as missing.

The corrected output separates verified identity/content conflicts, missing-column probe unavailability, dependency unavailability, query failures (sanitized codes only) and authoritative missing rows. All unsafe outcomes still prevent writes. SELECT privilege and effective role ownership/USAGE are checked; tenant-filtered reads do not establish global absence. No row is overwritten or remapped. The report contains no business-row contents, so the original 16 flags remain unresolved until new authoritative probes run.

## Infrastructure and remaining live gates

Root and infra are independent npm projects, not a workspace. Pinned infra dependencies were installed with npm ci from the existing infra/package-lock.json, without changing manifests or lockfiles. The real infra compile target is npm --prefix infra run build (tsc --noEmit); it passes. The existing CDK tenant fallback UUID is retained. No CDK synth/deploy or AWS call was made.

A future authorized live run must repeat the expanded catalog and data probes. Four no-default missing columns may require additional reviewed data action; any missing core prerequisite remains blocked. Historical identity flags cannot be cleared from this report. The rule-version unique index remains the only known-blocked exception unless its authoritative duplicate count is zero. Conversion dependency, ownership, invalid UUID, orphan, cross-tenant and lock-timeout failures roll back. No live-safe count is inferred for the expanded inventory.

## Final offline validation

Every native command's exit code was checked explicitly. No migration, live audit/remediation command, seeding, database connection, AWS operation, commit or push was executed.

| Validation | Result | Exit code |
|---|---|---|
| Focused Jest: provenance conversion, drift, remediation, RLS catalog, tenant context, seeder, full schema coverage and demo identity preflight | 8 suites / 3,234 tests passed | 0 |
| Full Jest (`--runInBand`) | 167 suites / 4,487 tests passed; 10 suites / 62 tests skipped | 0 |
| `npx.cmd tsc --noEmit --incremental false` | Passed | 0 |
| `npm.cmd run build` | Passed | 0 |
| `npm.cmd --prefix infra run build` | Passed, actual infrastructure TypeScript target | 0 |
| `git diff --check` | Passed | 0 |

Full Jest explicitly disabled database integration gates and supplied empty connection variables to its child process so local dotenv configuration could not enable a database connection. Existing database-dependent tests remain skipped. The new migration and RLS behavior were validated by source checks and offline doubles; this is not PostgreSQL execution evidence.

Infrastructure installation used `npm ci --ignore-scripts --no-audit --no-fund` in `infra`, from its existing lockfile. Installed locked versions include aws-cdk-lib 2.266.0, constructs 10.8.1, aws-cdk 2.1139.0 and TypeScript 5.9.3. The infra lockfile SHA-256 remained `EDD28159BFE0DDD0C67FDBE0B969B6CB9E73BB4FB19FDD3F47C3D3C565CD7635`. Root/infra manifests and lockfiles are unchanged; dependency availability is no longer blocked.

## Files in this patch

- Migration and guard: `prisma/migrations/20260910180000_provenance_model_invocation_uuid/migration.sql`, `src/commands/provenance-uuid-repair.ts`, and its spec. `.gitignore` now includes this specific reviewed SQL migration despite the existing SQL ignore rule.
- Inventory and audit: `src/commands/rcm-seed-required-schema.ts`, its spec, `rcm-seed-prerequisites.ts`, `rcm-seed-schema.ts`, `live-demo-schema.ts`, `live-aurora-drift.ts`, its spec, and `audit-live-aurora-drift.ts`.
- Guarded execution and tenant context: `src/commands/remediate-live-demo.ts`, its spec, `seed-rcm-mock-data.ts`, `rcm-rls-schema.spec.ts`, and `rcm-tenant-context.spec.ts`.
- Identity diagnostics: `src/modules/demo_run/live-demo-seed-preflight.ts` and its spec.
- Documentation: this report and `docs/rcm/live-aurora-seed-extension-inventory.md`.
- Existing infrastructure change retained and compiled: `infra/lib/medexa-dev-stack.ts`, including `PRODUCTION_FALLBACK_TENANT_ID=00000000-0000-4000-8000-000000000001`.

The supplied read-only findings, existing extension-plan file and unrelated existing edits were preserved. Prisma schema, historical migrations, the 718-row manifest and its scenario content were not changed.

**SAFE for local review: all requested offline validations pass. Live execution remains blocked until authoritative current probes satisfy every applicable gate; the expanded live unsafe count is not yet known.**
