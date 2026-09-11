# RCM final local source review - 2026-09-11

This follow-up cross-checks the supplied review findings against the actual working source. It continues all existing uncommitted work. No live database, AWS, shared database, migration, seeding, deployment, secret read/change, staging, commit or push was performed. The inventory remains **1,049** and the manifest remains **718 rows**; neither was expanded or rewritten in this follow-up. Historical migrations, Prisma schema and both dependency lockfiles are unchanged.

## Findings fixed

| Finding | Local change and evidence |
|---|---|
| Numeric NULL compared equal to zero | `valuesEqual` now compares normalized decimal digits and exponent, without `Number(actual)`. NULL, undefined, booleans, blanks, malformed strings, NaN and Infinity are rejected. Finite numbers, driver decimal strings, scientific notation and bigint representations retain exact comparison. |
| PostgreSQL decimals rounded before comparison | `inspectOneRow` overlays numeric scalar fields as SQL text in its JSON projection. This prevents JSON parsing from rounding database NUMERIC values into a false compatible match. SQL NULL remains JSON null. Direct tests and real-preflight doubles verify NULL/zero and monetary precision conflicts with zero mutations. |
| Non-reproducible Docker dependency fallback | Only `RUN npm ci || npm install` changed to `RUN npm ci`. No manifest or lockfile workaround was used. |
| Standalone seed lacked shared authoritative schema verification | Catalog reads were extracted unchanged in scope to non-CLI `live-aurora-catalog.ts`, with compatibility re-exports from the audit CLI. `seed-schema-preflight.ts` runs the shared source verifiers, catalog reader and classifiers before business reads or inserts, including dry-run and transaction-local preflight. |
| Count alone could be mistaken for schema approval | The seed gate checks the complete named inventory and each classification. Missing, mismatched, unsafe and unavailable contracts block even if remediation could repair them. Verified equivalent legacy key names are accepted only with valid, ready, immediate canonical key evidence. The rule-version repair exception never exempts the seed gate. |
| Unknown measured-minute probe mapped to zero | A missing aggregate result now stays unknown (`-1`), and the repair classifier accepts only an explicit zero. The probe now names `public.service_order`. This is a fail-closed correction, not an inventory expansion. |
| Audit/remediation help behavior | Both now return help before constructing a Prisma service or connecting. All three command help paths are tested with database construction and network attempts made fatal. |

The 19-column coverage from the previous patch remains intact. Four NOT NULL columns without database defaults still require authoritative emptiness for additive remediation: `scribe_session.session_type`, `authorization_request.e_tag`, `rule_layer_result.source_register`, and `rule_layer_result.rule_key`. Safe-to-add is not permission to seed before the columns exist and verify correctly.

## RLS proof scope and unresolved execution gate

**No tenant-scoped replacement for global preflight was adopted.** The production seed still requires authoritative global identity visibility before even attempting an insert. Missing or ambiguous visibility/policy/key evidence remains a blocker.

The call graph is `runSeedWorkflow` -> initial `preflightSeed` -> schema and global visibility gates -> identity/business reads. Only an apply request that passes this initial preflight enters `withSeedTenantTransaction`. The transaction-local GUC is set and verified there, then the locked preflight repeats. Putting the GUC there cannot satisfy the earlier global gate or disclose another tenant's identity.

`identitySql` can match global primary keys, and several child/assertion reads select by parent ID without a tenant predicate. The committed `20260826000000_enable_rls` policies use `tenant_id = current_setting('app.tenant_id')::uuid`, with FORCE RLS. The actual eight-table snapshot remains covered by catalog tests. Once those policies are forced, the reported non-superuser/non-BYPASSRLS owner cannot prove global absence. PostgreSQL's global key rejection at insert time would not satisfy the stronger existing requirement to prove global identity safety before attempting insertion.

A scoped design would require a separately reviewed change to that guarantee, verified tenant context before every scoped read (including dry-run), complete exact policy/role evidence, tenant-qualified relationships and lookups, and valid immediate global keys with sanitized transactional collision handling. This follow-up does not claim those conditions have been met. It does not disable/defer RLS, grant privileges, install SECURITY DEFINER helpers, relabel tenant absence as global absence, or permit hidden counts to become zero.

The standalone schema gate is an added requirement; it does not clear identity conflicts, establish global visibility or authorize any DDL. The original 12 demo-data and four demo-rule flags remain unresolved live facts. Existing diagnostics distinguish verified conflicts from unavailable or failed probes, and both categories block writes.

## Actual compiled repair statements

Tests call the actual `compileLiveAuroraRepairStatements` on a classified/planned provenance conversion with dependent index and FK repairs. They remove dollar-quoted procedural bodies when testing SQL statement boundaries. **No top-level BEGIN, START TRANSACTION, COMMIT, END or ROLLBACK is dispatched inside the outer transaction.** PL/pgSQL BEGIN/END inside the DO block is preserved.

The standalone new migration intentionally retains its own BEGIN/COMMIT. Its normalized source still matches the registered template. No nested-COMMIT defect was found and no valid migration transaction boundary was removed.

The checks prove the actual compiler emits the bounded lock settings and parent/child locks, then the guarded TEXT-to-UUID conversion, then dependent index/FK DDL. Production call-order checks verify `lockProvenanceBeforePreflight` precedes the first transaction-local catalog snapshot. Unknown allowlist entries/source hashes fail before dispatch. A later dispatch failure propagates to the outer transaction and stops subsequent policy work; real PostgreSQL rollback validation is separately gated below.

## Real PostgreSQL integration validation

**NOT RUN: no native PostgreSQL server/client installation was available.** No fallback to Docker, Aurora or any existing database was attempted. The supported native configuration and isolated lifecycle are documented in [native-postgres-integration.md](native-postgres-integration.md).

`provenance-rls.postgres-integration.spec.ts` contains ten opt-in engine tests. Native mode uses `RCM_NATIVE_PG_INTEGRATION=1` and an absolute `RCM_NATIVE_PG_BIN_DIR` containing PostgreSQL 17.x `initdb`, `pg_ctl`, `postgres` and `psql`. It creates a unique temporary cluster/database on an available loopback-only port and accepts no database URL or existing server. The application role is NOSUPERUSER/NOBYPASSRLS; its ownership does not bypass FORCE RLS. The older Docker-only flag remains distinct for compatibility and was not used in the native validation task.

Coverage includes valid/null-preserving conversion, dependency/invalid/orphan/cross-tenant rejection, actual held locks before the first snapshot, later-failure rollback of DDL and DML, FORCE RLS same-tenant insertion and zero-insert rerun, unknown catalog counts under FORCE, hidden global primary-key collision with complete rollback, and read-only tenant reads. These lower-level tenant primitives do **not** certify the full 718-row seeder's blocked global preflight. Until the suite runs successfully, none of these tests count as engine evidence.

## Packaging and normal deployment behavior

The Docker runner copies the entire compiled `dist`, `prisma/schema.prisma`, and the entire migration directory. Production TypeScript inputs include the seed, audit and remediation commands. Packaging tests run every source verifier against the source tree copied by Docker. A real image was not built in this environment; source-copy/build evidence is distinct from an inspected fresh image.

`.github/workflows/deploy-live-be.yml` keeps `run_live_demo_remediation` default false. Normal pushes skip the explicit remediation/E2E step. Only a manual dispatch with that option true invokes `remediate:live-demo -- --apply` and synthetic E2E. The workflow was not changed or run.

Docker starts `dist/main.js`, which bootstraps Nest and the database modules. `src/infrastructure/database/database.config.ts` sets `synchronize: false`, discovers compiled TypeORM migrations, and runs them exactly when `TYPEORM_MIGRATIONS_RUN === 'true'`. CDK injects that secret-backed setting. The source default is false, but the actual live value remains unverified; no live secrets were read. These are TypeORM migrations, not automatic execution of the new Prisma SQL migration.

Prisma startup connects without automatically migrating or invoking the 718-row seed. However, `RulesPrismaSync.onModuleInit` calls `seedCategories`, which upserts eight resolution-category records. `ReviewSlaWorker` also schedules runtime writes unless explicitly disabled. Therefore a normal application deployment is **not** proven free of migrations or data writes merely because manual remediation is false. These existing behaviors were inspected and left intact.

## Validation and remaining gates

Native command exit codes were checked explicitly. Full Jest disabled inherited database gates and connection values in its child environment; skipped integrations are not counted as passes.

| Validation | Result | Native exit |
|---|---|---|
| Focused Jest (11 selected suites) | 10 suites / 3,335 tests passed; one suite / ten PostgreSQL tests skipped | 0 |
| Full Jest | 169 suites / 4,588 tests passed; 11 suites / 72 tests skipped | 0 |
| `npx.cmd tsc --noEmit --incremental false` | Passed | 0 |
| `npm.cmd run build` | Passed, including Prisma client generation (no database operation) | 0 |
| `npm.cmd --prefix infra run build` | Passed, actual `tsc --noEmit` target using the existing pinned installation | 0 |
| Three compiled command artifacts and their `--help` paths | Present at `dist/commands`; all exit successfully with DB construction/network made fatal | 0 each |
| Compiled authoritative source verification | All 1,049 contracts verified against local schema/migration sources | 0 |
| `git diff --check` | Passed | 0 |
| Real PostgreSQL integration suite | NOT RUN: no native PostgreSQL 17.x binaries/installation | Not executed |

The full Jest log is retained locally as `%TEMP%/medexa-source-review-full-jest.log`. Git status, tracked diff statistics and no-index statistics for intended new files are captured separately as `%TEMP%/medexa-source-review-git-summary.txt`; untracked files were not staged to obtain statistics. The supplied read-only findings and existing extension-plan file remain untouched and are identified as preserved user inputs in that snapshot.

This follow-up changes `Dockerfile`, the numeric comparison/projection and schema gate in `seed-rcm-mock-data.ts` and its spec, the audit/remediation entrypoints, shared inventory validation in `live-aurora-drift.ts` and its spec, transaction-boundary specs, the tenant-context spec's isolated schema double, and these review documents. New follow-up files are `live-aurora-catalog.ts`, `seed-schema-preflight.ts` and its spec, `rcm-command-packaging.spec.ts`, `provenance-rls.postgres-integration.spec.ts`, and this report. Earlier uncommitted migration, coverage, RLS, identity and CDK work is retained.

Live apply remains blocked until:

1. The ten isolated PostgreSQL integration tests pass and a fresh runner image can be built/inspected.
2. The RLS/global-preflight execution contract is satisfied without a new privilege bypass or an unreviewed scope change.
3. A future authorized expanded live audit verifies current required schema, identities, source-backed repair probes and transactional locks. The 16 identity flags, four no-default additions and unknown current unsafe count cannot be cleared offline.
4. The rule-version key exists with proven valid immediate semantics before seeding; remediation may retain its known-blocked status only while its authoritative duplicate probe has not passed.
5. Normal-startup TypeORM migration configuration and existing bootstrap writes are explicitly accounted for before deployment. Source defaults do not establish live configuration.

Local unit/build validation does not constitute live-apply approval.
