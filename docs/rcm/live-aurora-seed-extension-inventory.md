# RCM seed extension: authoritative Aurora inventory

Offline source review against HEAD 8396ae1. No Aurora connection or live classification was performed. The original 48-object inventory is retained, with appeal.appeal_draft corrected to JSONB; 217 explicit contracts are added (265 total). All other physical contracts and the 718-row seed remain unchanged.

## Source evidence and appeal contract resolution

- denial_case.appeal_draft: baseline TEXT; AppealsAgent writes JSON.stringify(draftJson). The September structured-draft migration alters only appeal. Prisma Json is not authority for changing the denial column. Existing JSONB denial storage is reported unsafe, never normalized.
- appeal.appeal_draft: canonical nullable JSONB with no default, as required by Prisma, the current application and [the structured appeal migration](../../prisma/migrations/20260909150000_structured_appeal_draft/migration.sql:16). The storage guard shares the legacy column classification and emits no duplicate DDL. Only the exact committed `ALTER TABLE "appeal" ALTER COLUMN "appeal_draft" TYPE jsonb USING "appeal_draft"::jsonb;` is allowed for TEXT conversion. The migration's preceding UPDATE is not replayed. Missing storage receives a nullable JSONB column, combining the baseline nullability with the committed final type.
- provenance: the baseline defines model_invocation_id UUID referencing model_invocation_log, and nullable rule_ids TEXT[] with an empty-array default. The later CREATE TABLE IF NOT EXISTS fallback defines TEXT invocation IDs and NOT NULL arrays, but does not alter an existing baseline table. Alternate physical shapes are unsafe; no normalization is inferred from Prisma.
- QueryStatus: baseline Open, Closed; Saif migration appends Answered. MissingLaterality is application vocabulary stored in TEXT, not a database enum. ADDENDUM/SUBMITTED and Clarification are application string constants, not database enum additions.

## Runtime safety

Every new object uses one of the four requested classifications. Present mismatches remain blocked except for the explicitly proven appeal TEXT-to-JSONB conversion; the legacy measured-minutes MISMATCHED_SAFE_REPAIR behavior remains unchanged. The legacy differently-named unique-index classification is also retained.

Catalog and data probes finish before any DDL and repeat inside the existing SERIALIZABLE transaction. Raw catalog existence prevents hidden information_schema objects being treated as absent. The entire allowlisted DDL batch is checked before its first statement, executes with a transaction-local public search path, and propagates errors for rollback. Postchecks repeat the complete inventory. No catch-and-continue DDL, updates or backfills are added. The only new cast is the exact committed appeal ALTER, gated by the read-only probe.

For existing TEXT, table-wide visibility must be authoritative under the current role/RLS settings. The reader checks availability of `pg_catalog.pg_input_is_valid(text,text)` before counting every non-null value rejected by `pg_catalog.pg_input_is_valid(appeal_draft, 'pg_catalog.jsonb')`. No tenant filter or stored value is returned. JSONB input validation also rejects JSON that cannot survive the required JSONB cast. PostgreSQL documents the validator in [input validation functions](https://www.postgresql.org/docs/16/functions-info.html#FUNCTIONS-INFO-VALIDITY). Unsupported validation (including older servers), missing counts, incomplete visibility or invalid_json_count > 0 is unsafe. Query errors propagate and abort; no validation function is created and no fallback parser is used.

## Classification rules

- **appeal column / storage**: Exact pg_catalog JSONB, nullable, no default, non-generated: PRESENT_COMPLIANT. Missing column with an existing safe table: MISSING_SAFE_ADDITIVE. Otherwise-identical TEXT with authoritative visibility, supported validation and invalid_json_count = 0: MISMATCHED_SAFE_REPAIR. Any other mismatch or missing proof: UNSAFE_REQUIRES_DATA_ACTION. The storage entry delegates DDL to the column entry; compilation requires a matching supplier and validates all statement hashes before any write.
- **enum**: PRESENT_COMPLIANT for committed labels/order. Missing type or Answered label: MISSING_SAFE_ADDITIVE from committed DDL. Other labels/order: UNSAFE_REQUIRES_DATA_ACTION.
- **table**: PRESENT_COMPLIANT when the physical table exists (child objects checked separately). Missing: MISSING_SAFE_ADDITIVE only with complete baseline DDL, safe referenced UUID unique keys, safe enum dependencies and post-RLS bypass visibility; otherwise UNSAFE_REQUIRES_DATA_ACTION.
- **column**: PRESENT_COMPLIANT only for exact type/schema, default, nullability, length/precision and non-generated semantics. Missing nullable/defaulted columns: MISSING_SAFE_ADDITIVE with safe parent/dependencies. Missing NOT NULL/no-default: requires authoritative emptiness. All present mismatches: UNSAFE_REQUIRES_DATA_ACTION.
- **primary_key**: PRESENT_COMPLIANT for validated, non-deferrable id PK with canonical unique index. Missing: MISSING_SAFE_ADDITIVE only with authoritative zero duplicate/null-key proof, or a safely created empty parent. Mismatches/collisions: UNSAFE_REQUIRES_DATA_ACTION.
- **foreign_key**: PRESENT_COMPLIANT for exact validated non-deferrable public-schema FK, keys and delete/update actions. Missing: MISSING_SAFE_ADDITIVE only with safe columns, referenced unique key, authoritative visibility on both existing tables and zero orphans (or proven empty/new-null child). Otherwise UNSAFE_REQUIRES_DATA_ACTION.
- **index**: PRESENT_COMPLIANT for exact valid/ready btree key, uniqueness, null, predicate, expression, collation/opclass and sort semantics; physical name may differ. Missing: MISSING_SAFE_ADDITIVE after column checks; unique indexes additionally require authoritative zero duplicates. Collisions/mismatches: UNSAFE_REQUIRES_DATA_ACTION.
- **check**: PRESENT_COMPLIANT for exact validated CHECK. Missing: MISSING_SAFE_ADDITIVE with safe columns and authoritative zero violations or new/empty parent; otherwise UNSAFE_REQUIRES_DATA_ACTION.
- **security**: PRESENT_COMPLIANT only with enabled+forced RLS and exactly the committed public/permissive tenant_isolation policy. Missing policy/settings: MISSING_SAFE_ADDITIVE only with safe tenant_id and provable post-RLS bypass visibility. Existing policy mismatches: UNSAFE_REQUIRES_DATA_ACTION.
- **function**: PRESENT_COMPLIANT for exact zero-argument plpgsql trigger body, invoker security and no custom configuration. Missing: MISSING_SAFE_ADDITIVE using CREATE FUNCTION only. Existing differences: UNSAFE_REQUIRES_DATA_ACTION; never replace.
- **trigger**: PRESENT_COMPLIANT for exact enabled BEFORE ROW event/function binding with no WHEN/arguments. Missing: MISSING_SAFE_ADDITIVE with safe parent and function; existing mismatch: UNSAFE_REQUIRES_DATA_ACTION.

## Exact added objects

These are conditional classification contracts, not claims about live presence. Full new-table columns include nullable/defaulted dependencies omitted from INSERT statements, because safely creating a table requires its complete committed definition. Existing consultation-note fields and the appeal tenant key are included where needed to verify addendum/index dependencies.

| Object | Rule | Exact definition/dependency | Source migration |
|---|---|---|---|
| `storage:appeal.appeal_draft` | storage | Canonical JSONB; shares column classification and delegates its single repair | [20260909150000_structured_appeal_draft](../../prisma/migrations/20260909150000_structured_appeal_draft/migration.sql) |
| `enum:QueryStatus` | enum | QueryStatus | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `enum:QueryStatus.Answered` | enum | Answered | [20260907120000_wp_saif_ambient_reintegration](../../prisma/migrations/20260907120000_wp_saif_ambient_reintegration/migration.sql) |
| `table:recovery_case` | table | Complete baseline DDL + separately classified keys/indexes/RLS | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `recovery_case.id` | column | UUID NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `recovery_case.tenant_id` | column | UUID NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `recovery_case.case_id` | column | UUID | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `recovery_case.reason` | column | VARCHAR(64) NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `recovery_case.subrogation_target` | column | VARCHAR(64) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `recovery_case.status` | column | VARCHAR(64) NOT NULL DEFAULT 'FLAGGED' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `recovery_case.amount_aed` | column | DECIMAL(12,2) NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `recovery_case.fwa_flag` | column | BOOLEAN NOT NULL DEFAULT false | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `recovery_case.hical_required` | column | BOOLEAN NOT NULL DEFAULT false | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `recovery_case.created_by` | column | VARCHAR(128) NOT NULL DEFAULT '' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `recovery_case.updated_by` | column | VARCHAR(128) NOT NULL DEFAULT '' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `recovery_case.created_at` | column | TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `recovery_case.updated_at` | column | TIMESTAMP(3) NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `recovery_case.deleted_at` | column | TIMESTAMP(3) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `primary:recovery_case.recovery_case_pkey` | primary_key | UNIQUE (id) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `table:hical_report` | table | Complete baseline DDL + separately classified keys/indexes/RLS | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `hical_report.id` | column | UUID NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `hical_report.tenant_id` | column | UUID NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `hical_report.recovery_case_id` | column | UUID NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `hical_report.denial_case_id` | column | UUID | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `hical_report.report_ref` | column | TEXT NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `hical_report.submitted_to` | column | TEXT NOT NULL DEFAULT 'DHIC' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `hical_report.law_reference` | column | TEXT NOT NULL DEFAULT 'Law 11/2013' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `hical_report.filed_at` | column | TIMESTAMP(3) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `hical_report.status` | column | VARCHAR(32) NOT NULL DEFAULT 'DRAFT' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `hical_report.created_by` | column | VARCHAR(128) NOT NULL DEFAULT '' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `hical_report.updated_by` | column | VARCHAR(128) NOT NULL DEFAULT '' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `hical_report.created_at` | column | TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `hical_report.updated_at` | column | TIMESTAMP(3) NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `hical_report.deleted_at` | column | TIMESTAMP(3) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `primary:hical_report.hical_report_pkey` | primary_key | UNIQUE (id) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `table:complaint_case` | table | Complete baseline DDL + separately classified keys/indexes/RLS | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `complaint_case.id` | column | UUID NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `complaint_case.tenant_id` | column | UUID NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `complaint_case.case_id` | column | UUID | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `complaint_case.category` | column | VARCHAR(64) NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `complaint_case.detail` | column | TEXT NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `complaint_case.status` | column | VARCHAR(64) NOT NULL DEFAULT 'LOGGED' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `complaint_case.intake_source` | column | VARCHAR(32) NOT NULL DEFAULT 'MANUAL' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `complaint_case.deadline_at` | column | TIMESTAMP(3) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `complaint_case.created_by` | column | VARCHAR(128) NOT NULL DEFAULT '' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `complaint_case.updated_by` | column | VARCHAR(128) NOT NULL DEFAULT '' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `complaint_case.created_at` | column | TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `complaint_case.updated_at` | column | TIMESTAMP(3) NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `complaint_case.deleted_at` | column | TIMESTAMP(3) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `primary:complaint_case.complaint_case_pkey` | primary_key | UNIQUE (id) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `table:agent_run` | table | Complete baseline DDL + separately classified keys/indexes/RLS | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `agent_run.id` | column | UUID NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `agent_run.tenant_id` | column | UUID NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `agent_run.case_id` | column | UUID | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `agent_run.visit_id` | column | UUID | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `agent_run.agent` | column | VARCHAR(32) NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `agent_run.mode` | column | VARCHAR(32) NOT NULL DEFAULT 'Shadow' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `agent_run.status` | column | VARCHAR(32) NOT NULL DEFAULT 'Pending' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `agent_run.started_at` | column | TIMESTAMP(3) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `agent_run.completed_at` | column | TIMESTAMP(3) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `agent_run.error_message` | column | TEXT NOT NULL DEFAULT '' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `agent_run.execution_metadata` | column | JSONB NOT NULL DEFAULT '{}' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `agent_run.model_provider` | column | VARCHAR(64) NOT NULL DEFAULT 'mock' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `agent_run.input_tokens` | column | INTEGER NOT NULL DEFAULT 0 | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `agent_run.output_tokens` | column | INTEGER NOT NULL DEFAULT 0 | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `agent_run.created_by` | column | VARCHAR(128) NOT NULL DEFAULT '' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `agent_run.updated_by` | column | VARCHAR(128) NOT NULL DEFAULT '' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `agent_run.created_at` | column | TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `agent_run.updated_at` | column | TIMESTAMP(3) NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `agent_run.deleted_at` | column | TIMESTAMP(3) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `primary:agent_run.agent_run_pkey` | primary_key | UNIQUE (id) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `table:model_invocation_log` | table | Complete baseline DDL + separately classified keys/indexes/RLS | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `model_invocation_log.id` | column | UUID NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `model_invocation_log.tenant_id` | column | UUID NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `model_invocation_log.agent` | column | VARCHAR(32) NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `model_invocation_log.model` | column | VARCHAR(32) NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `model_invocation_log.prompt_version` | column | TEXT NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `model_invocation_log.input_tokens` | column | INTEGER NOT NULL DEFAULT 0 | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `model_invocation_log.output_tokens` | column | INTEGER NOT NULL DEFAULT 0 | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `model_invocation_log.cached` | column | BOOLEAN NOT NULL DEFAULT false | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `model_invocation_log.latency_ms` | column | INTEGER | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `model_invocation_log.guardrail_action` | column | TEXT | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `model_invocation_log.tokenized` | column | BOOLEAN NOT NULL DEFAULT true | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `model_invocation_log.request_ref` | column | TEXT | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `model_invocation_log.created_at` | column | TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `primary:model_invocation_log.model_invocation_log_pkey` | primary_key | UNIQUE (id) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `table:ai_invocation` | table | Complete baseline DDL + separately classified keys/indexes/RLS | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.id` | column | UUID NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.tenant_id` | column | UUID NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.agent_run_id` | column | UUID NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.visit_id` | column | UUID | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.eligibility_check_id` | column | UUID | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.task` | column | VARCHAR(128) NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.provider` | column | VARCHAR(64) NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.model_identifier` | column | VARCHAR(255) NOT NULL DEFAULT '' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.prompt_version` | column | VARCHAR(64) NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.status` | column | VARCHAR(32) NOT NULL DEFAULT 'STARTED' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.started_at` | column | TIMESTAMP(3) NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.completed_at` | column | TIMESTAMP(3) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.latency_ms` | column | INTEGER NOT NULL DEFAULT 0 | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.input_tokens` | column | INTEGER NOT NULL DEFAULT 0 | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.output_tokens` | column | INTEGER NOT NULL DEFAULT 0 | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.guardrail_status` | column | VARCHAR(32) NOT NULL DEFAULT '' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.error_category` | column | VARCHAR(64) NOT NULL DEFAULT '' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.request_id` | column | VARCHAR(255) NOT NULL DEFAULT '' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.correlation_id` | column | VARCHAR(128) NOT NULL DEFAULT '' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.metadata` | column | JSONB NOT NULL DEFAULT '{}' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.created_by` | column | VARCHAR(128) NOT NULL DEFAULT '' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.updated_by` | column | VARCHAR(128) NOT NULL DEFAULT '' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.created_at` | column | TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.updated_at` | column | TIMESTAMP(3) NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `ai_invocation.deleted_at` | column | TIMESTAMP(3) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `primary:ai_invocation.ai_invocation_pkey` | primary_key | UNIQUE (id) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `table:provenance` | table | Complete baseline DDL + separately classified keys/indexes/RLS | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `provenance.id` | column | UUID NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `provenance.tenant_id` | column | UUID NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `provenance.resource_type` | column | TEXT NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `provenance.resource_id` | column | UUID NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `provenance.source` | column | TEXT NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `provenance.agent` | column | TEXT | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `provenance.model_invocation_id` | column | UUID | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `provenance.rule_ids` | column | TEXT[] DEFAULT ARRAY[]::TEXT[] | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `provenance.created_at` | column | TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `primary:provenance.provenance_pkey` | primary_key | UNIQUE (id) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `table:documentation_query` | table | Complete baseline DDL + separately classified keys/indexes/RLS | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `documentation_query.id` | column | UUID NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `documentation_query.tenant_id` | column | UUID NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `documentation_query.case_id` | column | UUID NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `documentation_query.reason` | column | TEXT NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `documentation_query.status` | column | "QueryStatus" NOT NULL DEFAULT 'Open' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `documentation_query.created_at` | column | TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `documentation_query.updated_at` | column | TIMESTAMP(3) NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `documentation_query.note_id` | column | UUID NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `documentation_query.question` | column | TEXT NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `documentation_query.raised_by` | column | UUID NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `documentation_query.raised_at` | column | TIMESTAMP(3) NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `documentation_query.response_note_id` | column | UUID | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `documentation_query.responded_at` | column | TIMESTAMP(3) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `documentation_query.closed_at` | column | TIMESTAMP(3) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `documentation_query.created_by` | column | VARCHAR(128) NOT NULL DEFAULT '' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `documentation_query.updated_by` | column | VARCHAR(128) NOT NULL DEFAULT '' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `documentation_query.deleted_at` | column | TIMESTAMP(3) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `primary:documentation_query.documentation_query_pkey` | primary_key | UNIQUE (id) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `appeal.tenant_id` | column | UUID NOT NULL | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `denial_case.appeal_draft` | column | TEXT | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `appeal.urgency_score` | column | DECIMAL(5,2) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `appeal.value_score` | column | DECIMAL(5,2) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `appeal.winnability_score` | column | DECIMAL(5,2) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `appeal.priority_score` | column | DECIMAL(5,2) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `appeal.regulatory_citation` | column | TEXT | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `appeal.submitted_at` | column | TIMESTAMP(3) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `appeal.outcome_at` | column | TIMESTAMP(3) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `consultation_note.case_id` | column | UUID | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `consultation_note.parent_note_id` | column | UUID | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `consultation_note.note_kind` | column | VARCHAR(32) NOT NULL DEFAULT 'CONSULTATION' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `consultation_note.status` | column | VARCHAR(32) NOT NULL DEFAULT 'DRAFT' | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `consultation_note.content_hash` | column | BYTEA | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `consultation_note.signed_at` | column | TIMESTAMP(3) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `consultation_note.signed_by` | column | UUID | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `consultation_note.signer_licence_id` | column | TEXT | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:documentation_query.documentation_query_tenant_id_fkey` | foreign_key | tenant_id -> public.tenant(id); DELETE CASCADE; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:documentation_query.documentation_query_case_id_fkey` | foreign_key | case_id -> public.case(id); DELETE CASCADE; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:documentation_query.documentation_query_note_id_fkey` | foreign_key | note_id -> public.consultation_note(id); DELETE CASCADE; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:documentation_query.documentation_query_raised_by_fkey` | foreign_key | raised_by -> public.app_user(id); DELETE RESTRICT; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:documentation_query.documentation_query_response_note_id_fkey` | foreign_key | response_note_id -> public.consultation_note(id); DELETE SET NULL; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:provenance.provenance_tenant_id_fkey` | foreign_key | tenant_id -> public.tenant(id); DELETE CASCADE; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:provenance.provenance_model_invocation_id_fkey` | foreign_key | model_invocation_id -> public.model_invocation_log(id); DELETE SET NULL; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:consultation_note.consultation_note_case_id_fkey` | foreign_key | case_id -> public.case(id); DELETE SET NULL; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:consultation_note.consultation_note_parent_note_id_fkey` | foreign_key | parent_note_id -> public.consultation_note(id); DELETE SET NULL; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:consultation_note.consultation_note_signed_by_fkey` | foreign_key | signed_by -> public.app_user(id); DELETE SET NULL; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:complaint_case.complaint_case_tenant_id_fkey` | foreign_key | tenant_id -> public.tenant(id); DELETE CASCADE; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:complaint_case.complaint_case_case_id_fkey` | foreign_key | case_id -> public.case(id); DELETE SET NULL; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:recovery_case.recovery_case_tenant_id_fkey` | foreign_key | tenant_id -> public.tenant(id); DELETE CASCADE; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:recovery_case.recovery_case_case_id_fkey` | foreign_key | case_id -> public.case(id); DELETE SET NULL; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:hical_report.hical_report_tenant_id_fkey` | foreign_key | tenant_id -> public.tenant(id); DELETE CASCADE; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:hical_report.hical_report_recovery_case_id_fkey` | foreign_key | recovery_case_id -> public.recovery_case(id); DELETE CASCADE; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:hical_report.hical_report_denial_case_id_fkey` | foreign_key | denial_case_id -> public.denial_case(id); DELETE SET NULL; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:agent_run.agent_run_tenant_id_fkey` | foreign_key | tenant_id -> public.tenant(id); DELETE CASCADE; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:agent_run.agent_run_case_id_fkey` | foreign_key | case_id -> public.case(id); DELETE SET NULL; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:agent_run.agent_run_visit_id_fkey` | foreign_key | visit_id -> public.visit(id); DELETE CASCADE; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:model_invocation_log.model_invocation_log_tenant_id_fkey` | foreign_key | tenant_id -> public.tenant(id); DELETE CASCADE; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:ai_invocation.ai_invocation_tenant_id_fkey` | foreign_key | tenant_id -> public.tenant(id); DELETE CASCADE; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:ai_invocation.ai_invocation_agent_run_id_fkey` | foreign_key | agent_run_id -> public.agent_run(id); DELETE CASCADE; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:ai_invocation.ai_invocation_visit_id_fkey` | foreign_key | visit_id -> public.visit(id); DELETE CASCADE; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `fk:ai_invocation.ai_invocation_eligibility_check_id_fkey` | foreign_key | eligibility_check_id -> public.eligibility_check(id); DELETE CASCADE; UPDATE CASCADE | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `index:documentation_query.documentation_query_tenant_id_case_id_status_idx` | index | (tenant_id, case_id, status) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `index:provenance.provenance_tenant_id_resource_type_resource_id_idx` | index | (tenant_id, resource_type, resource_id) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `index:provenance.provenance_model_invocation_id_idx` | index | (model_invocation_id) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `index:appeal.appeal_tenant_id_priority_score_idx` | index | (tenant_id, priority_score) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `index:complaint_case.complaint_case_tenant_id_status_idx` | index | (tenant_id, status) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `index:complaint_case.complaint_case_tenant_id_category_idx` | index | (tenant_id, category) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `index:complaint_case.complaint_case_case_id_idx` | index | (case_id) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `index:recovery_case.recovery_case_tenant_id_status_idx` | index | (tenant_id, status) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `index:recovery_case.recovery_case_tenant_id_reason_idx` | index | (tenant_id, reason) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `index:recovery_case.recovery_case_case_id_idx` | index | (case_id) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `index:hical_report.hical_report_tenant_id_recovery_case_id_idx` | index | (tenant_id, recovery_case_id) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `index:hical_report.hical_report_denial_case_id_idx` | index | (denial_case_id) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `index:hical_report.hical_report_tenant_id_report_ref_key` | index | UNIQUE (tenant_id, report_ref) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `index:agent_run.agent_run_tenant_id_agent_status_idx` | index | (tenant_id, agent, status) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `index:model_invocation_log.model_invocation_log_tenant_id_created_at_idx` | index | (tenant_id, created_at) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `index:model_invocation_log.model_invocation_log_tenant_id_agent_model_idx` | index | (tenant_id, agent, model) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `index:ai_invocation.ai_invocation_tenant_id_task_started_at_idx` | index | (tenant_id, task, started_at) | [0_squashed_baseline](../../prisma/migrations/0_squashed_baseline/migration.sql) |
| `check:documentation_query.chk_documentation_query_answered_fields` | check | status::text <> 'Answered' OR (response_note_id IS NOT NULL AND responded_at IS NOT NULL) | [20260907120000_wp_saif_ambient_reintegration](../../prisma/migrations/20260907120000_wp_saif_ambient_reintegration/migration.sql) |
| `check:documentation_query.chk_documentation_query_closed_fields` | check | status::text <> 'Closed' OR closed_at IS NOT NULL | [20260907120000_wp_saif_ambient_reintegration](../../prisma/migrations/20260907120000_wp_saif_ambient_reintegration/migration.sql) |
| `security:recovery_case.tenant_isolation` | security | tenant_isolation | [20260826000000_enable_rls](../../prisma/migrations/20260826000000_enable_rls/migration.sql) |
| `security:hical_report.tenant_isolation` | security | tenant_isolation | [20260826000000_enable_rls](../../prisma/migrations/20260826000000_enable_rls/migration.sql) |
| `security:complaint_case.tenant_isolation` | security | tenant_isolation | [20260826000000_enable_rls](../../prisma/migrations/20260826000000_enable_rls/migration.sql) |
| `security:agent_run.tenant_isolation` | security | tenant_isolation | [20260826000000_enable_rls](../../prisma/migrations/20260826000000_enable_rls/migration.sql) |
| `security:model_invocation_log.tenant_isolation` | security | tenant_isolation | [20260826000000_enable_rls](../../prisma/migrations/20260826000000_enable_rls/migration.sql) |
| `security:ai_invocation.tenant_isolation` | security | tenant_isolation | [20260826000000_enable_rls](../../prisma/migrations/20260826000000_enable_rls/migration.sql) |
| `security:provenance.tenant_isolation` | security | tenant_isolation | [20260826000000_enable_rls](../../prisma/migrations/20260826000000_enable_rls/migration.sql) |
| `security:documentation_query.tenant_isolation` | security | tenant_isolation | [20260826000000_enable_rls](../../prisma/migrations/20260826000000_enable_rls/migration.sql) |
| `function:medexa_addendum_submitted_immutable` | function | medexa_addendum_submitted_immutable | [20260907120000_wp_saif_ambient_reintegration](../../prisma/migrations/20260907120000_wp_saif_ambient_reintegration/migration.sql) |
| `function:medexa_note_section_addendum_submitted_immutable` | function | medexa_note_section_addendum_submitted_immutable | [20260907120000_wp_saif_ambient_reintegration](../../prisma/migrations/20260907120000_wp_saif_ambient_reintegration/migration.sql) |
| `trigger:consultation_note.trg_addendum_submitted_immutable` | trigger | BEFORE ROW UPDATE -> medexa_addendum_submitted_immutable | [20260907120000_wp_saif_ambient_reintegration](../../prisma/migrations/20260907120000_wp_saif_ambient_reintegration/migration.sql) |
| `trigger:note_section.trg_note_section_addendum_submitted_update` | trigger | BEFORE ROW UPDATE -> medexa_note_section_addendum_submitted_immutable | [20260907120000_wp_saif_ambient_reintegration](../../prisma/migrations/20260907120000_wp_saif_ambient_reintegration/migration.sql) |
| `trigger:note_section.trg_note_section_addendum_submitted_delete` | trigger | BEFORE ROW DELETE -> medexa_note_section_addendum_submitted_immutable | [20260907120000_wp_saif_ambient_reintegration](../../prisma/migrations/20260907120000_wp_saif_ambient_reintegration/migration.sql) |
