import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';

export const APPEAL_DRAFT_MIGRATION = '20260909150000_structured_appeal_draft';
export const APPEAL_DRAFT_CONVERSION_DDL = 'ALTER TABLE "appeal" ALTER COLUMN "appeal_draft" TYPE jsonb USING "appeal_draft"::jsonb;';

export type SchemaColumnRow = {
  table_name: string;
  column_name: string;
  data_type: string;
  udt_name: string;
  udt_schema?: string;
  domain_name?: string | null;
  is_nullable: string;
  column_default: string | null;
  character_maximum_length?: number | bigint | null;
  datetime_precision?: number | bigint | null;
  numeric_precision?: number | bigint | null;
  numeric_scale?: number | bigint | null;
  is_identity?: string;
  is_generated?: string;
  generation_expression?: string | null;
};

export type SchemaIndexRow = { tablename: string; indexname: string };
export type SchemaEnumRow = { type_name: string };
export type SchemaConstraintRow = {
  table_name: string;
  constraint_name?: string;
  constraint_type: string;
};

export type DmmfFieldLike = {
  name: string;
  dbName?: string | null;
  kind: string;
  type: string;
  isIgnored?: boolean;
};
export type DmmfModelLike = {
  name: string;
  dbName?: string | null;
  fields: DmmfFieldLike[];
};
export type DmmfEnumLike = { name: string; dbName?: string | null };

export type PhysicalSchemaContract = {
  tables: string[];
  columns: Array<{ table: string; column: string }>;
  indexes: Array<{ table: string; name: string }>;
  constraints: Array<{
    table: string;
    type: 'PRIMARY KEY' | 'FOREIGN KEY';
    name?: string;
  }>;
  enums: string[];
  notRuntimeRequired: string[];
};

export type RepairDefinition = {
  kind: 'column' | 'table' | 'index' | 'constraint';
  object: string;
  sourceMigration: string;
  precheck: { schema: 'public'; table: string; column?: string };
  ddl: string;
  statements: readonly string[];
  safeWhenMissing: boolean;
  unsafeReason?: string;
  postcheck: (row: SchemaColumnRow) => boolean;
};

export type RepairPlanItem = {
  object: string;
  sourceMigration: string;
  ddl: string;
  ddlHash: string;
};

export type SchemaAudit = {
  requiredTableCount: number;
  requiredColumnCount: number;
  requiredIndexCount: number;
  requiredConstraintCount: number;
  requiredEnumCount: number;
  missingRequiredObjects: string[];
  mismatchedRequiredObjects: string[];
  safeRepairs: RepairPlanItem[];
  unsafeRepairs: string[];
  notRuntimeRequired: string[];
  authHistory: AuthHistoryDiagnostics;
  complete: boolean;
};

export type AuthHistoryDiagnostics = {
  tableExists: boolean;
  missingColumns: string[];
  mismatchedColumns: string[];
  missingIndexes: string[];
  missingConstraints: string[];
  safeAdditiveRepairs: string[];
  unsafeRepairs: string[];
  unsafeRepairReasons: Array<{ object: string; reason: string }>;
};

/** Exact delegates reached by readiness plus the canonical DEMO-1/2/3 flow. */
export const LIVE_DEMO_RUNTIME_MODELS = [
  'Tenant', 'Payer', 'Coverage', 'Patient', 'Facility', 'AppUser', 'Visit',
  'EligibilityCheck', 'EligibilityCheckItem', 'EligibilityBenefit',
  'EligibilityCandidate', 'EligibilityRoutingIntent',
  'Encounter', 'ConsultationNote', 'NoteSection', 'ServiceOrder',
  'AuthorizationRequest', 'AuthorizationRequestHistory', 'DocumentRequirement',
  'PriorAuthPolicy', 'Case', 'Diagnosis', 'ServiceLine', 'ActivityObservation',
  'Rule', 'RuleVersion', 'AdmissionRule', 'RuleLayerResult',
  'RegulatoryRule', 'BrvrRule', 'ResolutionCategory',
  'GraduationCell', 'ShadowComparison', 'Divergence', 'DivergenceResolution',
  'AgentRun', 'ModelInvocationLog', 'AgentDecision', 'OutboxEvent',
  'ClaimSubmission', 'EclaimPayload', 'ScrubFinding', 'Resubmission',
  'Remittance', 'RemitLine', 'Reconciliation', 'Variance', 'ReconException',
  'DenialCode', 'DenialCase', 'Appeal', 'EvidenceItem', 'AppealAssignment',
  'RecoveryCase', 'HicalReport',
] as const;

export const LIVE_DEMO_REQUIRED_INDEXES = [
  { table: 'rule', name: 'rule_tenant_id_code_key' },
  { table: 'rule_version', name: 'rule_version_rule_id_version_key' },
  {
    table: 'authorization_request_history',
    name: 'authorization_request_history_tenant_id_service_order_id_created_at_idx',
  },
  {
    table: 'authorization_request_history',
    name: 'authorization_request_history_authorization_request_id_version_idx',
  },
] as const;

export const AUTH_HISTORY_COLUMNS = [
  'id',
  'tenant_id',
  'authorization_request_id',
  'service_order_id',
  'event_type',
  'version',
  'actor',
  'correlation_id',
  'ruleset_hash',
  'prompt_hash',
  'payload',
  'created_at',
] as const;

export const AUTH_HISTORY_INDEXES = [
  'authorization_request_history_tenant_id_service_order_id_created_at_idx',
  'authorization_request_history_authorization_request_id_version_idx',
] as const;

export const AUTH_HISTORY_CONSTRAINTS = [
  'authorization_request_history_pkey',
  'authorization_request_history_tenant_id_fkey',
  'authorization_request_history_authorization_request_id_fkey',
] as const;

const BASELINE = '0_squashed_baseline';
const COMPAT = '20260825120000_wp26_wp27_required_schema_compatibility';
const GROUP_K = '20260825_group_k_preauth_p0';
const L2 = '20260826010000_l2_criterion_and_release_reason';
const DRIFT = '20260827160000_drift_detection';
const PROPOSALS = '20260827180000_divergence_rule_proposals';
const REMIT = '20260824_add_remitline_varianceaed_ragembed_vector';
const AUDIT_PROVENANCE = '20260824160000_wp39_wp40_audit_provenance';
const SAIF = '20260907120000_wp_saif_ambient_reintegration';
const AUTH_HISTORY = '20260902120000_preauth_operation_and_history';

function normalized(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, '').replace(/"/g, '').toLowerCase();
}

function shape(args: {
  udt: string;
  nullable: boolean;
  defaultIncludes?: string;
  defaultAbsent?: boolean;
  maxLength?: number;
  datetimePrecision?: number;
  generated?: boolean;
  expressionIncludes?: string;
}): (row: SchemaColumnRow) => boolean {
  return (row) => {
    if (row.udt_name !== args.udt) return false;
    if ((row.is_nullable === 'YES') !== args.nullable) return false;
    if (args.defaultAbsent && row.column_default !== null) return false;
    if (args.defaultIncludes && !normalized(row.column_default).includes(normalized(args.defaultIncludes))) {
      return false;
    }
    if (
      args.maxLength !== undefined &&
      Number(row.character_maximum_length) !== args.maxLength
    ) return false;
    if (
      args.datetimePrecision !== undefined &&
      Number(row.datetime_precision) !== args.datetimePrecision
    ) return false;
    if (args.generated !== undefined && (row.is_generated === 'ALWAYS') !== args.generated) {
      return false;
    }
    if (
      args.expressionIncludes &&
      !normalized(row.generation_expression).includes(normalized(args.expressionIncludes))
    ) {
      return false;
    }
    return true;
  };
}

function repair(
  object: string,
  sourceMigration: string,
  ddl: string,
  postcheck: RepairDefinition['postcheck'],
  options: { safeWhenMissing?: boolean; unsafeReason?: string } = {},
): RepairDefinition {
  return {
    kind: 'column',
    object,
    sourceMigration,
    precheck: {
      schema: 'public',
      table: object.slice(0, object.indexOf('.')),
      column: object.slice(object.indexOf('.') + 1),
    },
    ddl,
    statements: [ddl],
    postcheck,
    safeWhenMissing: options.safeWhenMissing !== false,
    unsafeReason: options.unsafeReason,
  };
}

function tableRepair(
  table: string,
  sourceMigration: string,
  statements: readonly string[],
): RepairDefinition {
  return {
    kind: 'table',
    object: `table:${table}`,
    sourceMigration,
    precheck: { schema: 'public', table },
    ddl: statements.join(';\n'),
    statements,
    safeWhenMissing: true,
    postcheck: () => true,
  };
}

function indexRepair(table: string, name: string, sourceMigration: string, ddl: string): RepairDefinition {
  return {
    kind: 'index',
    object: `index:${table}.${name}`,
    sourceMigration,
    precheck: { schema: 'public', table },
    ddl,
    statements: [ddl],
    safeWhenMissing: true,
    postcheck: () => true,
  };
}

function constraintRepair(
  table: string,
  name: string,
  sourceMigration: string,
  ddl: string,
): RepairDefinition {
  return {
    kind: 'constraint',
    object: `constraint:${table}.${name}`,
    sourceMigration,
    precheck: { schema: 'public', table },
    ddl,
    statements: [ddl],
    safeWhenMissing: false,
    unsafeReason: 'existing rows require a complete read-only validity proof',
    postcheck: () => true,
  };
}

/**
 * Allowlist only. Every statement is copied from the named committed migration
 * and is additive/idempotent when the column is absent. Present-but-wrong
 * objects are never altered because that would require a conversion or rewrite.
 */
export const LIVE_DEMO_REPAIR_REGISTRY: readonly RepairDefinition[] = [
  tableRepair('authorization_request_history', AUTH_HISTORY, [
    `CREATE TABLE IF NOT EXISTS "authorization_request_history" (
  "id" UUID NOT NULL,
  "tenant_id" UUID NOT NULL,
  "authorization_request_id" UUID NOT NULL,
  "service_order_id" UUID NOT NULL,
  "event_type" VARCHAR(64) NOT NULL,
  "version" INTEGER NOT NULL,
  "actor" VARCHAR(128) NOT NULL DEFAULT '',
  "correlation_id" VARCHAR(64),
  "ruleset_hash" VARCHAR(64),
  "prompt_hash" VARCHAR(64),
  "payload" JSONB NOT NULL DEFAULT '{}',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "authorization_request_history_pkey" PRIMARY KEY ("id")
)`,
    `CREATE INDEX IF NOT EXISTS "authorization_request_history_tenant_id_service_order_id_created_at_idx"
  ON "authorization_request_history"("tenant_id", "service_order_id", "created_at")`,
    `CREATE INDEX IF NOT EXISTS "authorization_request_history_authorization_request_id_version_idx"
  ON "authorization_request_history"("authorization_request_id", "version")`,
    `ALTER TABLE "authorization_request_history"
  ADD CONSTRAINT "authorization_request_history_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
    `ALTER TABLE "authorization_request_history"
  ADD CONSTRAINT "authorization_request_history_authorization_request_id_fkey"
  FOREIGN KEY ("authorization_request_id") REFERENCES "authorization_request"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
    'ALTER TABLE "authorization_request_history" ENABLE ROW LEVEL SECURITY',
    'ALTER TABLE "authorization_request_history" FORCE ROW LEVEL SECURITY',
    `CREATE POLICY authorization_request_history_tenant_isolation ON authorization_request_history
  USING (tenant_id = current_setting('app.tenant_id', true)::uuid)
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid)`,
  ]),
  repair('authorization_request_history.id', AUTH_HISTORY,
    'ALTER TABLE "authorization_request_history" ADD COLUMN IF NOT EXISTS "id" UUID NOT NULL',
    shape({ udt: 'uuid', nullable: false, defaultAbsent: true }), {
      safeWhenMissing: false,
      unsafeReason: 'NOT NULL column has no canonical default for existing rows',
    }),
  repair('authorization_request_history.tenant_id', AUTH_HISTORY,
    'ALTER TABLE "authorization_request_history" ADD COLUMN IF NOT EXISTS "tenant_id" UUID NOT NULL',
    shape({ udt: 'uuid', nullable: false, defaultAbsent: true }), {
      safeWhenMissing: false,
      unsafeReason: 'NOT NULL column has no canonical default for existing rows',
    }),
  repair('authorization_request_history.authorization_request_id', AUTH_HISTORY,
    'ALTER TABLE "authorization_request_history" ADD COLUMN IF NOT EXISTS "authorization_request_id" UUID NOT NULL',
    shape({ udt: 'uuid', nullable: false, defaultAbsent: true }), {
      safeWhenMissing: false,
      unsafeReason: 'NOT NULL column has no canonical default for existing rows',
    }),
  repair('authorization_request_history.service_order_id', AUTH_HISTORY,
    'ALTER TABLE "authorization_request_history" ADD COLUMN IF NOT EXISTS "service_order_id" UUID NOT NULL',
    shape({ udt: 'uuid', nullable: false, defaultAbsent: true }), {
      safeWhenMissing: false,
      unsafeReason: 'NOT NULL column has no canonical default for existing rows',
    }),
  repair('authorization_request_history.event_type', AUTH_HISTORY,
    'ALTER TABLE "authorization_request_history" ADD COLUMN IF NOT EXISTS "event_type" VARCHAR(64) NOT NULL',
    shape({ udt: 'varchar', nullable: false, defaultAbsent: true, maxLength: 64 }), {
      safeWhenMissing: false,
      unsafeReason: 'NOT NULL column has no canonical default for existing rows',
    }),
  repair('authorization_request_history.version', AUTH_HISTORY,
    'ALTER TABLE "authorization_request_history" ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL',
    shape({ udt: 'int4', nullable: false, defaultAbsent: true }), {
      safeWhenMissing: false,
      unsafeReason: 'NOT NULL column has no canonical default for existing rows',
    }),
  repair('authorization_request_history.actor', AUTH_HISTORY,
    'ALTER TABLE "authorization_request_history" ADD COLUMN IF NOT EXISTS "actor" VARCHAR(128) NOT NULL DEFAULT \'\'',
    shape({ udt: 'varchar', nullable: false, defaultIncludes: "''", maxLength: 128 }), {
      safeWhenMissing: false,
      unsafeReason: 'adding the canonical NOT NULL default would populate existing rows',
    }),
  repair('authorization_request_history.correlation_id', AUTH_HISTORY,
    'ALTER TABLE "authorization_request_history" ADD COLUMN IF NOT EXISTS "correlation_id" VARCHAR(64)',
    shape({ udt: 'varchar', nullable: true, defaultAbsent: true, maxLength: 64 })),
  repair('authorization_request_history.ruleset_hash', AUTH_HISTORY,
    'ALTER TABLE "authorization_request_history" ADD COLUMN IF NOT EXISTS "ruleset_hash" VARCHAR(64)',
    shape({ udt: 'varchar', nullable: true, defaultAbsent: true, maxLength: 64 })),
  repair('authorization_request_history.prompt_hash', AUTH_HISTORY,
    'ALTER TABLE "authorization_request_history" ADD COLUMN IF NOT EXISTS "prompt_hash" VARCHAR(64)',
    shape({ udt: 'varchar', nullable: true, defaultAbsent: true, maxLength: 64 })),
  repair('authorization_request_history.payload', AUTH_HISTORY,
    'ALTER TABLE "authorization_request_history" ADD COLUMN IF NOT EXISTS "payload" JSONB NOT NULL DEFAULT \'{}\'',
    shape({ udt: 'jsonb', nullable: false, defaultIncludes: '{}' }), {
      safeWhenMissing: false,
      unsafeReason: 'adding the canonical NOT NULL default would populate existing rows',
    }),
  repair('authorization_request_history.created_at', AUTH_HISTORY,
    'ALTER TABLE "authorization_request_history" ADD COLUMN IF NOT EXISTS "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP',
    shape({
      udt: 'timestamp',
      nullable: false,
      defaultIncludes: 'current_timestamp',
      datetimePrecision: 3,
    }), {
      safeWhenMissing: false,
      unsafeReason: 'adding the canonical NOT NULL default would populate existing rows',
    }),
  indexRepair(
    'authorization_request_history',
    AUTH_HISTORY_INDEXES[0],
    AUTH_HISTORY,
    `CREATE INDEX IF NOT EXISTS "${AUTH_HISTORY_INDEXES[0]}"
  ON "authorization_request_history"("tenant_id", "service_order_id", "created_at")`,
  ),
  indexRepair(
    'authorization_request_history',
    AUTH_HISTORY_INDEXES[1],
    AUTH_HISTORY,
    `CREATE INDEX IF NOT EXISTS "${AUTH_HISTORY_INDEXES[1]}"
  ON "authorization_request_history"("authorization_request_id", "version")`,
  ),
  constraintRepair(
    'authorization_request_history',
    AUTH_HISTORY_CONSTRAINTS[0],
    AUTH_HISTORY,
    'ALTER TABLE "authorization_request_history" ADD CONSTRAINT "authorization_request_history_pkey" PRIMARY KEY ("id")',
  ),
  constraintRepair(
    'authorization_request_history',
    AUTH_HISTORY_CONSTRAINTS[1],
    AUTH_HISTORY,
    `ALTER TABLE "authorization_request_history"
  ADD CONSTRAINT "authorization_request_history_tenant_id_fkey"
  FOREIGN KEY ("tenant_id") REFERENCES "tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
  ),
  constraintRepair(
    'authorization_request_history',
    AUTH_HISTORY_CONSTRAINTS[2],
    AUTH_HISTORY,
    `ALTER TABLE "authorization_request_history"
  ADD CONSTRAINT "authorization_request_history_authorization_request_id_fkey"
  FOREIGN KEY ("authorization_request_id") REFERENCES "authorization_request"("id") ON DELETE CASCADE ON UPDATE CASCADE`,
  ),
  repair('patient.emirates_id', COMPAT,
    'ALTER TABLE "patient" ADD COLUMN IF NOT EXISTS "emirates_id" TEXT',
    shape({ udt: 'text', nullable: true })),
  repair('patient.full_name', COMPAT,
    'ALTER TABLE "patient" ADD COLUMN IF NOT EXISTS "full_name" TEXT',
    shape({ udt: 'text', nullable: true })),
  repair('audit_event.tenant_id', BASELINE,
    'ALTER TABLE "audit_event" ADD COLUMN IF NOT EXISTS "tenant_id" UUID NOT NULL',
    shape({ udt: 'uuid', nullable: false, defaultAbsent: true }), {
      safeWhenMissing: false,
      unsafeReason: 'NOT NULL tenant identity has no canonical default or safe backfill for existing audit rows',
    }),
  repair('audit_event.sequence', AUDIT_PROVENANCE,
    'ALTER TABLE "audit_event" ADD COLUMN IF NOT EXISTS "sequence" INTEGER NOT NULL DEFAULT 0',
    shape({ udt: 'int4', nullable: false, defaultIncludes: '0' })),
  repair('appeal.appeal_draft', APPEAL_DRAFT_MIGRATION,
    'ALTER TABLE "appeal" ADD COLUMN IF NOT EXISTS "appeal_draft" JSONB',
    (row) => row.udt_name === 'jsonb' && row.udt_schema === 'pg_catalog' && row.domain_name === null
      && row.is_nullable === 'YES' && row.column_default === null && row.is_generated === 'NEVER'),
  repair('consultation_note.scribe_session_id', BASELINE,
    'ALTER TABLE "consultation_note" ADD COLUMN IF NOT EXISTS "scribe_session_id" UUID',
    shape({ udt: 'uuid', nullable: true, defaultAbsent: true })),
  repair('denial_code.root_cause_family', COMPAT,
    'ALTER TABLE "denial_code" ADD COLUMN IF NOT EXISTS "root_cause_family" VARCHAR(8)',
    shape({ udt: 'varchar', nullable: false }), {
      safeWhenMissing: false,
      unsafeReason: 'canonical migration backfills from family before SET NOT NULL',
    }),
  repair('denial_code.evidence_category', COMPAT,
    'ALTER TABLE "denial_code" ADD COLUMN IF NOT EXISTS "evidence_category" VARCHAR(100)',
    shape({ udt: 'varchar', nullable: true })),
  repair('denial_code.fwa_flag', COMPAT,
    'ALTER TABLE "denial_code" ADD COLUMN IF NOT EXISTS "fwa_flag" BOOLEAN NOT NULL DEFAULT false',
    shape({ udt: 'bool', nullable: false, defaultIncludes: 'false' })),
  repair('denial_code.payer_specific_note', COMPAT,
    'ALTER TABLE "denial_code" ADD COLUMN IF NOT EXISTS "payer_specific_note" TEXT',
    shape({ udt: 'text', nullable: true })),
  repair('denial_code.effective_from', COMPAT,
    'ALTER TABLE "denial_code" ADD COLUMN IF NOT EXISTS "effective_from" DATE',
    shape({ udt: 'date', nullable: true })),
  repair('denial_code.effective_to', COMPAT,
    'ALTER TABLE "denial_code" ADD COLUMN IF NOT EXISTS "effective_to" DATE',
    shape({ udt: 'date', nullable: true })),
  repair('denial_code.imported_at', COMPAT,
    'ALTER TABLE "denial_code" ADD COLUMN IF NOT EXISTS "imported_at" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP',
    shape({ udt: 'timestamp', nullable: false, defaultIncludes: 'current_timestamp' }), {
      safeWhenMissing: false,
      unsafeReason: 'canonical migration backfills existing rows before SET NOT NULL',
    }),
  repair('encounter.visit_id', COMPAT,
    'ALTER TABLE "encounter" ADD COLUMN IF NOT EXISTS "visit_id" UUID',
    shape({ udt: 'uuid', nullable: true })),
  repair('encounter.coverage_id', COMPAT,
    'ALTER TABLE "encounter" ADD COLUMN IF NOT EXISTS "coverage_id" UUID',
    shape({ udt: 'uuid', nullable: true })),
  repair('encounter.attested_at', COMPAT,
    'ALTER TABLE "encounter" ADD COLUMN IF NOT EXISTS "attested_at" TIMESTAMP(3)',
    shape({ udt: 'timestamp', nullable: true })),
  repair('encounter.version', COMPAT,
    'ALTER TABLE "encounter" ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 1',
    shape({ udt: 'int4', nullable: false, defaultIncludes: '1' })),
  repair('service_line.encounter_id', COMPAT,
    'ALTER TABLE "service_line" ADD COLUMN IF NOT EXISTS "encounter_id" UUID',
    shape({ udt: 'uuid', nullable: true })),
  repair('activity_observation.deleted_at', COMPAT,
    'ALTER TABLE "activity_observation" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMP(3)',
    shape({ udt: 'timestamp', nullable: true })),
  repair('activity_observation.updated_at', COMPAT,
    'ALTER TABLE "activity_observation" ADD COLUMN IF NOT EXISTS "updated_at" TIMESTAMP(3)',
    shape({ udt: 'timestamp', nullable: false }), {
      safeWhenMissing: false,
      unsafeReason: 'canonical migration backfills existing rows before SET NOT NULL',
    }),
  repair('remit_line.variance_aed', REMIT,
    'ALTER TABLE "remit_line" ADD COLUMN IF NOT EXISTS "variance_aed" DECIMAL(12, 2) NOT NULL DEFAULT 0.00',
    shape({ udt: 'numeric', nullable: false, defaultIncludes: '0.00' })),
  repair('remittance.era_meta', BASELINE,
    `ALTER TABLE "remittance" ADD COLUMN IF NOT EXISTS "era_meta" JSONB NOT NULL DEFAULT '{}'`,
    shape({ udt: 'jsonb', nullable: false, defaultIncludes: '{}' })),
  repair('prior_auth_policy.required_docs', BASELINE,
    `ALTER TABLE "prior_auth_policy" ADD COLUMN IF NOT EXISTS "required_docs" JSONB NOT NULL DEFAULT '[]'`,
    shape({ udt: 'jsonb', nullable: false, defaultIncludes: '[]' })),
  repair('authorization_request.necessity_narrative', GROUP_K,
    "ALTER TABLE authorization_request ADD COLUMN IF NOT EXISTS necessity_narrative TEXT NOT NULL DEFAULT ''",
    shape({ udt: 'text', nullable: false, defaultIncludes: "''::text" })),
  repair('document_requirement.kind', GROUP_K,
    "ALTER TABLE document_requirement ADD COLUMN IF NOT EXISTS kind VARCHAR(32) NOT NULL DEFAULT 'Other'",
    shape({ udt: 'varchar', nullable: false, defaultIncludes: 'other' })),
  repair('document_requirement.required_by', GROUP_K,
    'ALTER TABLE document_requirement ADD COLUMN IF NOT EXISTS required_by JSONB',
    shape({ udt: 'jsonb', nullable: true })),
  repair('rule.procedure_codes', GROUP_K,
    "ALTER TABLE rule ADD COLUMN IF NOT EXISTS procedure_codes TEXT[] NOT NULL DEFAULT '{}'",
    shape({ udt: '_text', nullable: false, defaultIncludes: '{}' })),
  repair('rule.encounter_class', GROUP_K,
    'ALTER TABLE rule ADD COLUMN IF NOT EXISTS encounter_class VARCHAR(32)',
    shape({ udt: 'varchar', nullable: true })),
  repair('rule.facility_id', GROUP_K,
    'ALTER TABLE rule ADD COLUMN IF NOT EXISTS facility_id UUID',
    shape({ udt: 'uuid', nullable: true })),
  repair('admission_rule.deleted_at', GROUP_K,
    'ALTER TABLE admission_rule ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ',
    shape({ udt: 'timestamptz', nullable: true })),
  ...[
    ['criteria', 'JSONB', shape({ udt: 'jsonb', nullable: true })],
    ['polarity', "VARCHAR(16) NOT NULL DEFAULT 'OBLIGATION'", shape({ udt: 'varchar', nullable: false, defaultIncludes: 'obligation' })],
    ['severity', "VARCHAR(16) NOT NULL DEFAULT 'BLOCKING'", shape({ udt: 'varchar', nullable: false, defaultIncludes: 'blocking' })],
    ['status', "VARCHAR(16) NOT NULL DEFAULT 'Active'", shape({ udt: 'varchar', nullable: false, defaultIncludes: 'active' })],
    ['effective_from', 'TIMESTAMP(3)', shape({ udt: 'timestamp', nullable: true })],
    ['effective_to', 'TIMESTAMP(3)', shape({ udt: 'timestamp', nullable: true })],
  ].map(([column, definition, matches]) => repair(
    `regulatory_rule.${String(column)}`,
    L2,
    `ALTER TABLE "regulatory_rule" ADD COLUMN IF NOT EXISTS "${String(column)}" ${String(definition)}`,
    matches as RepairDefinition['postcheck'],
  )),
  repair('service_order.release_block_code', L2,
    'ALTER TABLE "service_order" ADD COLUMN IF NOT EXISTS "release_block_code" VARCHAR(48)',
    shape({ udt: 'varchar', nullable: true })),
  repair('service_order.release_block_reason', L2,
    'ALTER TABLE "service_order" ADD COLUMN IF NOT EXISTS "release_block_reason" TEXT',
    shape({ udt: 'text', nullable: true })),
  repair('service_order.release_evaluated_at', L2,
    'ALTER TABLE "service_order" ADD COLUMN IF NOT EXISTS "release_evaluated_at" TIMESTAMP(3)',
    shape({ udt: 'timestamp', nullable: true })),
  repair('shadow_comparison.payer', DRIFT,
    'ALTER TABLE "shadow_comparison" ADD COLUMN IF NOT EXISTS "payer" VARCHAR(128)',
    shape({ udt: 'varchar', nullable: true })),
  repair('shadow_comparison.agent_id', DRIFT,
    'ALTER TABLE "shadow_comparison" ADD COLUMN IF NOT EXISTS "agent_id" VARCHAR(64)',
    shape({ udt: 'varchar', nullable: true })),
  repair('graduation_cell.hold_until_cases', DRIFT,
    'ALTER TABLE "graduation_cell" ADD COLUMN IF NOT EXISTS "hold_until_cases" INTEGER',
    shape({ udt: 'int4', nullable: true })),
  repair('graduation_cell.demoted_at', DRIFT,
    'ALTER TABLE "graduation_cell" ADD COLUMN IF NOT EXISTS "demoted_at" TIMESTAMP(3)',
    shape({ udt: 'timestamp', nullable: true })),
  repair('shadow_comparison.procedure_code', PROPOSALS,
    'ALTER TABLE "shadow_comparison" ADD COLUMN IF NOT EXISTS "procedure_code" VARCHAR(32)',
    shape({ udt: 'varchar', nullable: true })),
  repair('app_user.dha_licence_id', SAIF,
    'ALTER TABLE "app_user" ADD COLUMN IF NOT EXISTS "dha_licence_id" VARCHAR(32)',
    shape({ udt: 'varchar', nullable: true, defaultAbsent: true, maxLength: 32 })),
  repair('service_order.measured_minutes', SAIF,
    `ALTER TABLE service_order
ADD COLUMN IF NOT EXISTS measured_minutes integer GENERATED ALWAYS AS (
  CASE
    WHEN started_at IS NULL OR ended_at IS NULL THEN NULL
    ELSE floor(EXTRACT(EPOCH FROM (ended_at - started_at)) / 60)::integer
  END
) STORED`,
    shape({
      udt: 'int4',
      nullable: true,
      defaultAbsent: true,
      generated: true,
      expressionIncludes: 'ended_at-started_at',
    })),
];

export function projectPhysicalSchema(
  runtimeModelNames: readonly string[],
  models: readonly DmmfModelLike[],
  enumTypes: readonly DmmfEnumLike[] = [],
): PhysicalSchemaContract {
  const selected = runtimeModelNames.map((name) => {
    const model = models.find((candidate) => candidate.name === name);
    if (!model) throw new Error(`Required Prisma model is unavailable: ${name}`);
    return model;
  });
  const selectedNames = new Set(runtimeModelNames);
  const selectedTables = new Set(selected.map((model) => model.dbName ?? model.name));
  const physicalEnumNames = new Map(
    enumTypes.map((enumType) => [enumType.name, enumType.dbName ?? enumType.name]),
  );
  return {
    tables: selected.map((model) => model.dbName ?? model.name),
    columns: selected.flatMap((model) => {
      const table = model.dbName ?? model.name;
      return model.fields
        .filter((field) => field.kind !== 'object' && field.isIgnored !== true)
        .map((field) => ({ table, column: field.dbName ?? field.name }));
    }),
    indexes: LIVE_DEMO_REQUIRED_INDEXES
      .filter((entry) => selectedTables.has(entry.table))
      .map((entry) => ({ ...entry })),
    constraints: [
      ...selected.map((model) => {
        const table = model.dbName ?? model.name;
        return {
          table,
          type: 'PRIMARY KEY' as const,
          ...(table === 'authorization_request_history'
            ? { name: AUTH_HISTORY_CONSTRAINTS[0] }
            : {}),
        };
      }),
      ...(selectedTables.has('authorization_request_history')
        ? [
            {
              table: 'authorization_request_history',
              type: 'FOREIGN KEY' as const,
              name: AUTH_HISTORY_CONSTRAINTS[1],
            },
            {
              table: 'authorization_request_history',
              type: 'FOREIGN KEY' as const,
              name: AUTH_HISTORY_CONSTRAINTS[2],
            },
          ]
        : []),
    ],
    enums: [...new Set(selected.flatMap((model) =>
      model.fields
        .filter((field) => field.kind === 'enum')
        .map((field) => physicalEnumNames.get(field.type) ?? field.type),
    ))].sort(),
    notRuntimeRequired: models
      .map((model) => model.name)
      .filter((name) => !selectedNames.has(name))
      .sort(),
  };
}

export function buildLiveDemoSchemaContract(): PhysicalSchemaContract {
  const datamodel = Prisma.dmmf.datamodel as unknown as {
    models: DmmfModelLike[];
    enums: DmmfEnumLike[];
  };
  return projectPhysicalSchema(LIVE_DEMO_RUNTIME_MODELS, datamodel.models, datamodel.enums);
}

export function ddlHash(ddl: string): string {
  return createHash('sha256').update(ddl.trim()).digest('hex');
}

export function classifyLiveDemoSchema(
  expected: PhysicalSchemaContract,
  columns: SchemaColumnRow[],
  indexes: SchemaIndexRow[],
  constraints: SchemaConstraintRow[],
  enums: SchemaEnumRow[],
): SchemaAudit {
  const actualTables = new Set(columns.map((row) => row.table_name));
  const actualColumns = new Map(columns.map((row) => [`${row.table_name}.${row.column_name}`, row]));
  const actualIndexes = new Set(indexes.map((row) => `${row.tablename}.${row.indexname}`));
  const actualConstraintTypes = new Set(
    constraints.map((row) => `${row.table_name}.${row.constraint_type}`),
  );
  const actualConstraintNames = new Set(
    constraints.flatMap((row) =>
      row.constraint_name ? [`${row.table_name}.${row.constraint_name}`] : [],
    ),
  );
  const actualEnums = new Set(enums.map((row) => row.type_name));
  const registry = new Map(LIVE_DEMO_REPAIR_REGISTRY.map((entry) => [entry.object, entry]));
  const missing: string[] = [];

  for (const table of expected.tables) {
    if (!actualTables.has(table)) missing.push(`table:${table}`);
  }
  for (const entry of expected.columns) {
    if (!actualTables.has(entry.table)) continue;
    const object = `${entry.table}.${entry.column}`;
    if (!actualColumns.has(object)) missing.push(object);
  }
  for (const entry of expected.indexes) {
    if (!actualTables.has(entry.table)) continue;
    const object = `index:${entry.table}.${entry.name}`;
    if (!actualIndexes.has(`${entry.table}.${entry.name}`)) missing.push(object);
  }
  for (const entry of expected.constraints) {
    if (!actualTables.has(entry.table)) continue;
    const identifier = entry.name ?? entry.type;
    const object = `constraint:${entry.table}.${identifier}`;
    const exists = entry.name
      ? actualConstraintNames.has(`${entry.table}.${entry.name}`)
      : actualConstraintTypes.has(`${entry.table}.${entry.type}`);
    if (!exists) missing.push(object);
  }
  for (const entry of expected.enums) {
    if (!actualEnums.has(entry)) missing.push(`enum:${entry}`);
  }

  const mismatched = expected.columns.flatMap((entry) => {
    const object = `${entry.table}.${entry.column}`;
    const row = actualColumns.get(object);
    const definition = registry.get(object);
    return row && definition && !definition.postcheck(row) ? [object] : [];
  });
  const safeRepairs = missing.flatMap((object): RepairPlanItem[] => {
    const definition = registry.get(object);
    return definition?.safeWhenMissing
      ? [{
          object,
          sourceMigration: definition.sourceMigration,
          ddl: definition.ddl,
          ddlHash: ddlHash(definition.ddl),
        }]
      : [];
  });
  const safeNames = new Set(safeRepairs.map((entry) => entry.object));
  const unsafeRepairs = [
    ...missing.filter((object) => !safeNames.has(object)),
    ...mismatched,
  ].sort();
  const authPrefix = 'authorization_request_history.';
  const authTableExists = actualTables.has('authorization_request_history');
  const authMissingColumns = authTableExists
    ? AUTH_HISTORY_COLUMNS.filter((column) =>
        missing.includes(`${authPrefix}${column}`),
      )
    : [...AUTH_HISTORY_COLUMNS];
  const authMissingIndexes = authTableExists
    ? AUTH_HISTORY_INDEXES.filter((index) =>
        missing.includes(`index:${authPrefix}${index}`),
      )
    : [...AUTH_HISTORY_INDEXES];
  const authMissingConstraints = authTableExists
    ? AUTH_HISTORY_CONSTRAINTS.filter((constraint) =>
        missing.includes(`constraint:${authPrefix}${constraint}`),
      )
    : [...AUTH_HISTORY_CONSTRAINTS];
  const isAuthObject = (object: string) =>
    object.includes('authorization_request_history');
  const authUnsafeRepairReasons = unsafeRepairs
    .filter(isAuthObject)
    .map((object) => {
      const definition = registry.get(object);
      const reason = mismatched.includes(object)
        ? 'canonical physical shape mismatch; automatic alteration is prohibited'
        : definition?.unsafeReason ?? 'no canonical safe additive repair is allowlisted';
      return { object, reason };
    });

  return {
    requiredTableCount: expected.tables.length,
    requiredColumnCount: expected.columns.length,
    requiredIndexCount: expected.indexes.length,
    requiredConstraintCount: expected.constraints.length,
    requiredEnumCount: expected.enums.length,
    missingRequiredObjects: missing.sort(),
    mismatchedRequiredObjects: mismatched.sort(),
    safeRepairs: safeRepairs.sort((a, b) => a.object.localeCompare(b.object)),
    unsafeRepairs,
    notRuntimeRequired: expected.notRuntimeRequired,
    authHistory: {
      tableExists: authTableExists,
      missingColumns: authMissingColumns,
      mismatchedColumns: mismatched
        .filter((object) => object.startsWith(authPrefix))
        .map((object) => object.slice(authPrefix.length)),
      missingIndexes: authMissingIndexes,
      missingConstraints: authMissingConstraints,
      safeAdditiveRepairs: safeRepairs
        .map((repair) => repair.object)
        .filter(isAuthObject),
      unsafeRepairs: unsafeRepairs.filter(isAuthObject),
      unsafeRepairReasons: authUnsafeRepairReasons,
    },
    complete: missing.length === 0 && mismatched.length === 0,
  };
}

export function repairDefinitionFor(object: string): RepairDefinition | undefined {
  return LIVE_DEMO_REPAIR_REGISTRY.find((entry) => entry.object === object);
}

export const BASELINE_SOURCE_MIGRATION = BASELINE;
