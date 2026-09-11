# Medexa Aurora — Read-only findings and next local patch

## Scope and evidence boundary

This report combines a new read-only Aurora diagnostic with earlier retained CloudWatch audit/preflight logs. It does not certify the uncommitted local patch or authorize a live migration or seed run.

Local working repository: `C:\Users\TTT-2\Github\medexa-ai-backend`.

The user reports that the local RLS/provenance diagnostics patch passed 1,384 focused tests, TypeScript, application build, and diff checking. Separate infrastructure compilation remains unverified because CDK dependencies were unavailable offline. Those local results were reported by the user, not rerun by this diagnostic.

## 1. Deployment verified through AWS

- Account: `732681370746`
- Region: `us-east-1`
- Cluster: `medexa-dev`
- Service: `MedexaDevStack-ApiServiceC9037CF0-RSWvczkAov01`
- Task definition: `medexa-dev-api:64`
- Image tag: `ab360886b43e72a29f55c6bfceb470c76a66ce88`
- Running image digest: `sha256:e1ae463ce262aa489c35319727535a6c129ecbb705b6a7e61e60368db5a6a333`
- Desired/running/pending: `1 / 1 / 0`
- Rollout: `COMPLETED`; running task health: `HEALTHY`.
- `PRODUCTION_FALLBACK_TENANT_ID` was not present in the inspected task definition's environment or secret-name list. A local CDK fix is not evidence that it has deployed.

Sources: STS GetCallerIdentity; ECS DescribeServices, DescribeTaskDefinition, ListTasks, and DescribeTasks in this review.

## 2. Fresh read-only provenance/RLS diagnostic

Task ARN:
`arn:aws:ecs:us-east-1:732681370746:task/medexa-dev/f92f55f57cab4c0cb85575a41aa502a1`

CloudWatch:
- Group: `/medexa/dev/api`
- Stream: `api/ApiContainer/f92f55f57cab4c0cb85575a41aa502a1`

Task finished `STOPPED`, container exit code `0`, diagnostic `completed=true`.

The diagnostic reused the deployed application's IAM pool configuration without exposing credentials. PostgreSQL connection defaults were read-only and the query transaction was explicitly `REPEATABLE READ READ ONLY`. It ran catalog queries and aggregate counts, then rolled back. It did not run the seeder, DDL, business-data DML, or RLS modifications, and returned no patient or other business-row contents.

### Database/session facts

- Database and effective role: `postgres` / `postgres`
- Server version reported: `17.7`
- `transaction_read_only = on`
- `row_security = on` (session setting; this does NOT imply RLS is enabled on each table)
- Effective role `rolsuper = false`, `rolbypassrls = false`.

### Actual physical provenance shape

| Object | Observed shape |
|---|---|
| `public.provenance.model_invocation_id` | nullable `TEXT`; not generated or identity |
| `public.model_invocation_log.id` | non-null `UUID`; not generated or identity |
| Referenced key | `model_invocation_log_pkey`, validated primary key on `id`; backing unique index valid, ready, immediate |
| Provenance constraints/indexes returned | `provenance_pkey` only |

### Authoritative aggregate probes

Both tables had SELECT permission and RLS disabled; full-table visibility was authoritative for this diagnostic snapshot.

```text
nonnull_count      = 0
invalid_uuid_count = 0
orphan_count       = 0
pg_input_validator = supported
```

`nonnull_count=0` means no non-null model-invocation references were present. It does NOT establish that the provenance table has zero rows. It also does not establish that future concurrent writes will remain compatible.

The user reports the canonical contract is nullable UUID without a default and that no committed TEXT-to-UUID conversion currently exists. A new, narrowly scoped reviewed migration is therefore needed before authorizing such a repair. Do not present a newly proposed ALTER as already committed migration evidence.

### Actual RLS state on all eight tables

The following rows all had the same observed facts:

```text
owner = postgres
effective_owner = true
can_select = true
relrowsecurity = false
relforcerowsecurity = false
policies returned = none
```

Tables:

```text
recovery_case
hical_report
complaint_case
agent_run
model_invocation_log
ai_invocation
provenance
documentation_query
```

These are not already-compliant RLS objects. Complete catalog evidence and ownership support evaluating an exact missing-policy addition; the new local classifier has NOT been executed live. No policy was added or enabled by this diagnostic.

Important: after FORCE RLS is enabled, ownership alone no longer proves unrestricted business-row visibility for this non-superuser/non-BYPASSRLS role. Separate catalog-shape postchecks from tenant-scoped business checks; never infer global counts from hidden rows, and do not grant BYPASSRLS or weaken policies to make checks pass.

## 3. Confirmed coverage gap in the deployed 265-object inventory

Earlier CloudWatch sources re-read in this review:

- Seed preflight: `api/ApiContainer/dd3ea064c98a46b1b219dd99a2651df2`
- 265-object audit: `api/ApiContainer/a97f2d303482436eacfb1cdb24262fac`
- Remediation dry-run: `api/ApiContainer/b2dd189746af4f86990d273b8c60ab14`
- All streams are in `/medexa/dev/api`.

The retained seed preflight reported 27 missing columns. Comparing those exact names with all 265 distinct audit object IDs showed 8 were covered and 19 were absent from the deployed registry:

```text
dict_cpt.is_time_based
prior_auth_policy.status
scribe_session.session_type
scribe_session.audio_bucket_key
scribe_session.audio_duration_seconds
scribe_session.transcript_raw
scribe_session.transcript_cleaned
scribe_session.started_at
scribe_session.completed_at
scribe_session.created_by
scribe_session.updated_by
authorization_request.decision_code
authorization_request.readiness_score
authorization_request.version
authorization_request.e_tag
rule_layer_result.source_register
rule_layer_result.rule_key
rule_layer_result.version
rule_layer_result.inputs_given
```

This proves a deployed audit-coverage gap, not the current live presence of those columns at a later instant and not that each is safe to add. It must be cross-checked against the current local registry and authoritative source migrations. The 265-object inventory focused on an extension; its object count alone does not establish coverage of the complete seed manifest.

The old classification summary was:

```text
PRESENT_COMPLIANT            178
MISSING_SAFE_ADDITIVE         72
MISMATCHED_SAFE_REPAIR         3
UNSAFE_REQUIRES_DATA_ACTION   12
```

These are historical per-contract classifications, not permission to execute 75 DDL statements. For example, `storage:appeal.appeal_draft` is a guard/alias supplied by `appeal.appeal_draft`, not necessarily an independent repair.

## 4. Other retained remediation blockers

The earlier remediation dry-run also flagged 12 demo-data identity conflicts and 4 demo-rule identity conflicts while reporting `WRITES_EXECUTED=false` and `FAIL_STAGE=SCHEMA_OBJECT_UNSAFE_TO_REPAIR`.

Demo-data flags:

```text
brvr_rule:ECL-VR-014:identity_conflict
brvr_rule:ECL-VR-017:identity_conflict
brvr_rule:ECL-VR-043:identity_conflict
coverage:DEMO-1:identity_conflict
coverage:DEMO-2:identity_conflict
coverage:DEMO-3:identity_conflict
coverage:DEMO-4:identity_conflict
patient:DEMO-1:identity_conflict
patient:DEMO-2:identity_conflict
patient:DEMO-3:identity_conflict
patient:DEMO-4:identity_conflict
prior_auth_policy:NEXTCARE-DEMO:99213:identity_conflict
```

Demo-rule flags:

```text
rule:DEMO-ELIG-001:identity_conflict
rule:DEMO-PA-001:identity_conflict
rule_version:DEMO-ELIG-001:1:identity_conflict
rule_version:DEMO-PA-001:1:identity_conflict
```

These flags require investigation; they do NOT by themselves prove duplicate or incompatible business rows. Some items were simultaneously reported missing and unsafe. Distinguish verified identity differences from unavailable visibility, drifted-column queries, and other probe failures. Do not overwrite data, suppress flags, or silently remap identities to make the seed pass.

## 5. Requested next local-only implementation

### A. Provenance conversion

1. Confirm the current Prisma, migration, and application contract in the local repository.
2. Add a NEW timestamped migration for the exact nullable TEXT-to-UUID conversion, rather than editing historical migrations. Do not execute it in this task.
3. Preserve nulls, row identity, row count, tenant boundaries, and existing references. No value-cleanup UPDATE, NULLIF-based erasure, row deletion, or schema reset.
4. Register the exact new migration-backed DDL and source verification in the repair planner. Handle an already-compliant UUID column as a no-op. Unsupported shape, default/nullability mismatch, invalid UUID, unavailable count, or orphaned reference stays unsafe.
5. Recheck authority, value validity, reference-key integrity and dependencies under suitable transaction/DDL locking immediately before apply. Use bounded lock/statement timeouts. Old snapshots alone are not sufficient for live execution.
6. Resolve the FK/index dependency ordering only after the column conversion and referenced key are proven safe.

### B. Missing audit coverage

1. Compare the 19 names above with the current local registry.
2. Add each genuinely uncovered required schema contract using exact committed definitions and dependencies; where no authoritative migration exists, report the missing source and prepare a separately reviewable migration instead of inventing a live repair.
3. Add a regression test that every physical table/column and applicable required constraint used by the full seed manifest has an explicit verification contract or an explicit justified dependency/external-prerequisite contract.
4. Derive inventory counts from the registry. Do not preserve 265 by omitting required objects.
5. Do not classify populated NOT NULL additions as safe unless their exact default/data proof makes them safe.

### C. RLS and identity preflight

1. Preserve the stricter ambiguity/conflict handling in the user's new patch.
2. Use the observed eight-table catalog snapshot as a test fixture, not as a permanent live truth or blanket authorization.
3. Verify tenant-context handling for seed writes after RLS enable/FORCE, including cross-tenant negative tests. Do not confuse post-FORCE tenant visibility with global visibility.
4. Investigate the 12+4 retained identity flags. Correct only demonstrated diagnostic/lookup defects; real identity conflicts remain blockers.
5. Keep `unique:rule_version.uniq_rule_version` blocked unless its authoritative duplicate probe passes. Do not expand the known-unsafe allowlist to hide other blockers.

### D. Infra validation

Inspect the root and `infra/` package manifests, lockfiles/workspace setup, scripts, and TypeScript configs. Install the correct pinned CDK dependencies using the repository's actual package-manager arrangement where network access is available. Run the existing infrastructure compile/type-check target. Do not invent package versions, alter lockfiles just to install, or run CDK deploy.

If dependencies remain unavailable, report infra validation as BLOCKED, not passed. Application compilation does not validate a separate CDK project.

### E. Validation and deliverable

Preserve existing working-tree changes. No reset/stash/clean/force push; no schema push, live DB access, AWS mutation, seed run, commit, push, or deployment in this coding task.

Run focused provenance/RLS/coverage/identity/seed tests, full Jest as practical, TypeScript, application build, infrastructure compile, and `git diff --check`, checking native-command exit codes explicitly on Windows PowerShell. A nonzero exit code must stop the sequence; `$ErrorActionPreference` alone is not sufficient for every native command.

Report exact changed files; new migration path and guarded DDL; manifest and registry counts; source evidence for the 19 coverage items; resolution or retained blockers for identity flags; all test results; and remaining live gates. Do not change the 718-row business scenarios or weaken safety checks merely to produce a passing run.

## Final status at this review

- Actual live provenance TEXT shape is now confirmed.
- Value and orphan aggregates passed for the read-only snapshot, but no conversion was applied.
- The eight missing RLS configurations are confirmed; no policies were modified.
- The deployed inventory has a confirmed 19-column coverage gap relative to its retained seed preflight.
- Historical demo identity flags and separate infra compilation remain unresolved.
- No schema remediation or seeding was performed in this review.
