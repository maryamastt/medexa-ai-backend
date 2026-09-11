import { RCM_SEED_PREREQUISITES } from './rcm-seed-required-schema';
import { classifySeedPrerequisites, verifySeedPrerequisiteSources } from './rcm-seed-prerequisites';
import { PROVENANCE_UUID_GUARD_DDL, PROVENANCE_UUID_LOCK_STATEMENTS, PROVENANCE_UUID_MIGRATION, verifyProvenanceUuidMigration } from './provenance-uuid-repair';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { RCM_SCHEMA_CONTRACTS, classifyAppealDraft, classifyRcmSeedSchema, verifyRcmSchemaSources,
  type RcmConstraintRow, type RcmDataProbe, type RcmSecurityRow } from './rcm-seed-schema';
import {
  APPEAL_DRAFT_CONVERSION_DDL, APPEAL_DRAFT_MIGRATION,
  ddlHash,
  repairDefinitionFor,
  type RepairDefinition,
  type SchemaColumnRow,
} from './live-demo-schema';

export const LIVE_AURORA_COLUMN_OBJECTS = [
  'patient.emirates_id',
  'patient.full_name',
  'audit_event.tenant_id',
  'audit_event.sequence',
  'appeal.appeal_draft',
  'consultation_note.scribe_session_id',
  'denial_code.root_cause_family',
  'denial_code.evidence_category',
  'denial_code.fwa_flag',
  'denial_code.payer_specific_note',
  'denial_code.effective_from',
  'denial_code.effective_to',
  'denial_code.imported_at',
  'encounter.visit_id',
  'encounter.coverage_id',
  'encounter.attested_at',
  'encounter.version',
  'service_line.encounter_id',
  'activity_observation.deleted_at',
  'activity_observation.updated_at',
  'remit_line.variance_aed',
  'remittance.era_meta',
  'prior_auth_policy.required_docs',
  'authorization_request.necessity_narrative',
  'document_requirement.kind',
  'document_requirement.required_by',
  'rule.procedure_codes',
  'rule.encounter_class',
  'rule.facility_id',
  'admission_rule.deleted_at',
  'regulatory_rule.criteria',
  'regulatory_rule.polarity',
  'regulatory_rule.severity',
  'regulatory_rule.status',
  'regulatory_rule.effective_from',
  'regulatory_rule.effective_to',
  'service_order.release_block_code',
  'service_order.release_block_reason',
  'service_order.release_evaluated_at',
  'shadow_comparison.payer',
  'shadow_comparison.agent_id',
  'graduation_cell.hold_until_cases',
  'graduation_cell.demoted_at',
  'shadow_comparison.procedure_code',
  'app_user.dha_licence_id',
] as const;

export const MEASURED_MINUTES_OBJECT = 'service_order.measured_minutes' as const;

export type UniqueIndexContract = {
  object: string;
  logicalName: string;
  table: string;
  columns: readonly string[];
  unique: true;
  nullsNotDistinct: false;
  predicate: null;
  expressions: null;
  canonicalDatabaseName: string;
  sourceMigration: string;
};

export const LIVE_AURORA_UNIQUE_INDEXES: readonly UniqueIndexContract[] = [
  {
    object: 'unique:rule.uniq_rule_tenant_code',
    logicalName: 'uniq_rule_tenant_code',
    table: 'rule',
    columns: ['tenant_id', 'code'],
    unique: true,
    nullsNotDistinct: false,
    predicate: null,
    expressions: null,
    canonicalDatabaseName: 'rule_tenant_id_code_key',
    sourceMigration: '0_squashed_baseline',
  },
  {
    object: 'unique:rule_version.uniq_rule_version',
    logicalName: 'uniq_rule_version',
    table: 'rule_version',
    columns: ['rule_id', 'version'],
    unique: true,
    nullsNotDistinct: false,
    predicate: null,
    expressions: null,
    canonicalDatabaseName: 'rule_version_rule_id_version_key',
    sourceMigration: '0_squashed_baseline',
  },
] as const;

export const LIVE_AURORA_OBJECT_COUNT =
  LIVE_AURORA_COLUMN_OBJECTS.length + LIVE_AURORA_UNIQUE_INDEXES.length + 1 + RCM_SCHEMA_CONTRACTS.length + RCM_SEED_PREREQUISITES.length;

export const AUTHORITATIVE_SCHEMA_SHA256 =
  '05948261dd3f5256e18623604667827730fae04bd2067cb5eeda54f4c6f7f662';

export type DriftClassification =
  | 'PRESENT_COMPLIANT'
  | 'MISSING_SAFE_ADDITIVE'
  | 'MISMATCHED_SAFE_REPAIR'
  | 'UNSAFE_REQUIRES_DATA_ACTION'
  | 'SEMANTICALLY_PRESENT_DIFFERENT_NAME';

export type SemanticIndexRow = {
  canonical_semantics?: boolean;
  is_immediate?: boolean;
  table_name: string;
  index_name: string;
  is_unique: boolean;
  is_valid: boolean;
  nulls_not_distinct: boolean;
  key_columns: string[];
  predicate: string | null;
  expressions: string | null;
};

export type TableSafetyProbe = {
  table_name: string;
  row_count: bigint | number;
  visibility_authoritative: boolean;
};

export type UniqueDataProbe = {
  object: string;
  duplicate_group_count: bigint | number;
  visibility_authoritative: boolean;
};

export type MeasuredMinutesSafetyProbe = {
  expected_value_mismatch_count: bigint | number;
  visibility_authoritative: boolean;
  unmanaged_dependencies: string[];
};

export type LiveAuroraCatalogSnapshot = {
  tables: string[];
  columns: SchemaColumnRow[];
  indexes: SemanticIndexRow[];
  tableSafety: TableSafetyProbe[];
  uniqueData: UniqueDataProbe[];
  measuredMinutesSafety: MeasuredMinutesSafetyProbe | null;
  provenanceDependencies?: string[];
  provenanceInvocationSafety?: { visibility_authoritative: boolean; validation_supported: boolean;
    non_null_count: bigint | number | null; invalid_uuid_count: bigint | number | null; orphan_count: bigint | number | null; tenant_mismatch_count?: bigint | number | null };
  appealDraftSafety?: { visibility_authoritative: boolean; validation_supported: boolean; invalid_json_count: bigint | number | null };
  canBypassRls?: boolean;
  rcmRelations?: Array<{ name: string; kind: string }>;
  rcmConstraints?: RcmConstraintRow[];
  rcmData?: RcmDataProbe[];
  rcmSecurity?: RcmSecurityRow[];
  rcmEnums?: Array<{ type_name: string; labels: string[] }>;
  rcmFunctions?: Array<{ name: string; argument_count: number; language: string; return_type: string;
    security_definer: boolean; configuration: string[] | null; body: string }>;
  rcmTriggers?: Array<{ table_name: string; name: string; trigger_type: number; enabled: string;
    function_name: string; function_schema: string; has_condition: boolean; argument_count: number }>;
};

export type DriftObjectResult = {
  object: string;
  kind: 'column' | 'unique_index' | 'generated_column' | 'table' | 'foreign_key' | 'primary_key' | 'index' | 'enum' | 'check' | 'security' | 'function' | 'trigger' | 'storage';
  providedBy?: string;
  classification: DriftClassification;
  sourceMigration: string;
  repairDdlHash: string | null;
  actualDatabaseName: string | null;
  reason: string;
};

export type LiveAuroraDriftReport = {
  expectedObjectCount: number;
  classifiedObjectCount: number;
  allObjectsClassified: boolean;
  writesAllowed: false;
  objects: DriftObjectResult[];
};

export const KNOWN_BLOCKED_RULE_VERSION_OBJECT =
  'unique:rule_version.uniq_rule_version' as const;

export type LiveAuroraRepairPlan = {
  repairs: DriftObjectResult[];
  blocked: DriftObjectResult[];
  unexpectedUnsafe: DriftObjectResult[];
};

function normalizedSql(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, '').replace(/"/g, '').toLowerCase();
}

const CANONICAL_MEASURED_MINUTES_POSTGRES_DEPARSE = `CASE
  WHEN ((started_at IS NULL) OR (ended_at IS NULL)) THEN NULL::integer
  ELSE (floor((EXTRACT(epoch FROM (ended_at - started_at)) / (60)::numeric)))::integer
END`;

export function normalizeGeneratedExpression(value: string | null | undefined): string {
  return normalizedSql(value);
}

export function generatedExpressionMatches(
  actual: string | null | undefined,
  canonicalFromMigration: string,
): boolean {
  const normalizedActual = normalizeGeneratedExpression(actual);
  return normalizedActual === normalizeGeneratedExpression(canonicalFromMigration)
    || normalizedActual === normalizeGeneratedExpression(CANONICAL_MEASURED_MINUTES_POSTGRES_DEPARSE);
}

function tableAndColumn(object: string): [string, string] {
  const separator = object.indexOf('.');
  return [object.slice(0, separator), object.slice(separator + 1)];
}

function repairMetadata(definition: RepairDefinition | undefined): {
  sourceMigration: string;
  repairDdlHash: string | null;
} {
  return definition
    ? { sourceMigration: definition.sourceMigration, repairDdlHash: ddlHash(definition.ddl) }
    : { sourceMigration: 'UNRESOLVED', repairDdlHash: null };
}

function comparableSql(value: string | null): string {
  return normalizedSql(value).replace(/^\((.*)\)$/s, '$1');
}

export function indexSemanticsMatch(
  actual: SemanticIndexRow,
  expected: UniqueIndexContract,
): boolean {
  return actual.table_name === expected.table
    && actual.is_unique === expected.unique
    && actual.is_valid
    && actual.nulls_not_distinct === expected.nullsNotDistinct
    && actual.key_columns.length === expected.columns.length
    && actual.key_columns.every((column, index) => column === expected.columns[index])
    && comparableSql(actual.predicate) === comparableSql(expected.predicate)
    && comparableSql(actual.expressions) === comparableSql(expected.expressions);
}

function classifyColumn(
  object: string,
  snapshot: LiveAuroraCatalogSnapshot,
): DriftObjectResult {
  if (object === 'appeal.appeal_draft') return classifyAppealDraft(snapshot);
  const definition = repairDefinitionFor(object);
  const metadata = repairMetadata(definition);
  const [table, column] = tableAndColumn(object);
  const actual = snapshot.columns.find(
    (row) => row.table_name === table && row.column_name === column,
  );

  if (!snapshot.tables.includes(table)) {
    return {
      object, kind: 'column', classification: 'UNSAFE_REQUIRES_DATA_ACTION',
      ...metadata, actualDatabaseName: null,
      reason: `parent table public.${table} is absent; a column-only additive repair is insufficient`,
    };
  }
  if (actual) {
    const compliant = definition?.postcheck(actual) === true;
    return {
      object, kind: 'column',
      classification: compliant ? 'PRESENT_COMPLIANT' : 'UNSAFE_REQUIRES_DATA_ACTION',
      ...metadata, actualDatabaseName: column,
      reason: compliant
        ? 'physical column shape matches the committed canonical definition'
        : 'present column shape differs; no data-safe conversion is proven',
    };
  }
  if (!definition) {
    return {
      object, kind: 'column', classification: 'UNSAFE_REQUIRES_DATA_ACTION',
      ...metadata, actualDatabaseName: null,
      reason: 'no canonical committed-migration repair definition is available',
    };
  }
  if (definition.safeWhenMissing) {
    return {
      object, kind: 'column', classification: 'MISSING_SAFE_ADDITIVE',
      ...metadata, actualDatabaseName: null,
      reason: 'missing column has canonical additive/idempotent DDL',
    };
  }

  const tableProbe = snapshot.tableSafety.find((probe) => probe.table_name === table);
  const emptyWithProof = tableProbe?.visibility_authoritative === true
    && Number(tableProbe.row_count) === 0;
  return {
    object, kind: 'column',
    classification: emptyWithProof
      ? 'MISSING_SAFE_ADDITIVE'
      : 'UNSAFE_REQUIRES_DATA_ACTION',
    ...metadata, actualDatabaseName: null,
    reason: emptyWithProof
      ? 'NOT NULL/no-default column is safe because an authoritative probe proves the table empty'
      : definition.unsafeReason ?? 'existing or RLS-hidden rows require a data backfill',
  };
}

function classifyUniqueIndex(
  expected: UniqueIndexContract,
  snapshot: LiveAuroraCatalogSnapshot,
): DriftObjectResult {
  const semanticMatch = snapshot.indexes.find((row) => indexSemanticsMatch(row, expected));
  if (semanticMatch) {
    const differentName = semanticMatch.index_name !== expected.canonicalDatabaseName;
    return {
      object: expected.object,
      kind: 'unique_index',
      classification: differentName
        ? 'SEMANTICALLY_PRESENT_DIFFERENT_NAME'
        : 'PRESENT_COMPLIANT',
      sourceMigration: expected.sourceMigration,
      repairDdlHash: null,
      actualDatabaseName: semanticMatch.index_name,
      reason: differentName
        ? `unique index/constraint semantics match; physical identifier differs from ${expected.canonicalDatabaseName}`
        : 'unique index semantics and canonical physical identifier match',
    };
  }

  const sameName = snapshot.indexes.find(
    (row) => row.table_name === expected.table
      && row.index_name === expected.canonicalDatabaseName,
  );
  if (sameName) {
    return {
      object: expected.object, kind: 'unique_index',
      classification: 'UNSAFE_REQUIRES_DATA_ACTION',
      sourceMigration: expected.sourceMigration, repairDdlHash: null,
      actualDatabaseName: sameName.index_name,
      reason: 'canonical physical identifier exists with non-compliant uniqueness/key/predicate/expression semantics',
    };
  }

  const dataProbe = snapshot.uniqueData.find((probe) => probe.object === expected.object);
  const safe = dataProbe?.visibility_authoritative === true
    && String(dataProbe.duplicate_group_count) === '0';
  return {
    object: expected.object, kind: 'unique_index',
    classification: safe ? 'MISSING_SAFE_ADDITIVE' : 'UNSAFE_REQUIRES_DATA_ACTION',
    sourceMigration: expected.sourceMigration, repairDdlHash: null,
    actualDatabaseName: null,
    reason: safe
      ? 'no semantic match exists and an authoritative probe proves no duplicate key groups'
      : 'uniqueness cannot be added safely until an authoritative duplicate-key probe passes',
  };
}

function classifyMeasuredMinutes(
  snapshot: LiveAuroraCatalogSnapshot,
  canonicalExpression: string,
): DriftObjectResult {
  const definition = repairDefinitionFor(MEASURED_MINUTES_OBJECT);
  const metadata = repairMetadata(definition);
  const actual = snapshot.columns.find(
    (row) => row.table_name === 'service_order' && row.column_name === 'measured_minutes',
  );
  if (!snapshot.tables.includes('service_order')) {
    return {
      object: MEASURED_MINUTES_OBJECT, kind: 'generated_column',
      classification: 'UNSAFE_REQUIRES_DATA_ACTION', ...metadata,
      actualDatabaseName: null,
      reason: 'parent table public.service_order is absent',
    };
  }
  if (!actual) {
    return {
      object: MEASURED_MINUTES_OBJECT, kind: 'generated_column',
      classification: 'MISSING_SAFE_ADDITIVE', ...metadata,
      actualDatabaseName: null,
      reason: 'canonical GENERATED ALWAYS AS (...) STORED column is absent and additive',
    };
  }

  const exactShape = actual.udt_name === 'int4'
    && actual.is_nullable === 'YES'
    && actual.is_generated === 'ALWAYS'
    && generatedExpressionMatches(actual.generation_expression, canonicalExpression);
  if (exactShape) {
    return {
      object: MEASURED_MINUTES_OBJECT, kind: 'generated_column',
      classification: 'PRESENT_COMPLIANT', ...metadata,
      actualDatabaseName: 'measured_minutes',
      reason: 'type, generation mode, storage semantics and full canonical expression match',
    };
  }

  const probe = snapshot.measuredMinutesSafety;
  const safe = probe?.visibility_authoritative === true
    && String(probe.expected_value_mismatch_count) === '0'
    && probe.unmanaged_dependencies.length === 0;
  return {
    object: MEASURED_MINUTES_OBJECT, kind: 'generated_column',
    classification: safe ? 'MISMATCHED_SAFE_REPAIR' : 'UNSAFE_REQUIRES_DATA_ACTION',
    ...metadata, actualDatabaseName: 'measured_minutes',
    reason: safe
      ? 'column differs, but authoritative data equivalence and dependency probes permit the committed drop/recreate repair'
      : 'generated-column replacement needs authoritative data equivalence and zero unmanaged dependencies',
  };
}

export function classifyLiveAuroraDrift(
  snapshot: LiveAuroraCatalogSnapshot,
  canonicalMeasuredMinutesExpression: string,
): LiveAuroraDriftReport {
  const objects = [
    ...LIVE_AURORA_COLUMN_OBJECTS.map((object) => classifyColumn(object, snapshot)),
    ...LIVE_AURORA_UNIQUE_INDEXES.map((index) => classifyUniqueIndex(index, snapshot)),
    classifyMeasuredMinutes(snapshot, canonicalMeasuredMinutesExpression),
    ...classifyRcmSeedSchema(snapshot),
    ...classifySeedPrerequisites(snapshot),
  ];
  return {
    expectedObjectCount: LIVE_AURORA_OBJECT_COUNT,
    classifiedObjectCount: objects.length,
    allObjectsClassified: objects.length === LIVE_AURORA_OBJECT_COUNT,
    writesAllowed: false,
    objects,
  };
}

export function assertCompleteLiveAuroraInventory(report: LiveAuroraDriftReport): void {
  const expectedNames = [...LIVE_AURORA_COLUMN_OBJECTS, ...LIVE_AURORA_UNIQUE_INDEXES.map((i) => i.object), MEASURED_MINUTES_OBJECT,
    ...RCM_SCHEMA_CONTRACTS.map((c) => c.object), ...RCM_SEED_PREREQUISITES.map((c) => c.object)];
  const actualNames = new Set(report.objects.map((object) => object.object));
  if (!report.allObjectsClassified || report.classifiedObjectCount !== report.expectedObjectCount
    || report.expectedObjectCount !== LIVE_AURORA_OBJECT_COUNT || report.objects.length !== LIVE_AURORA_OBJECT_COUNT
    || actualNames.size !== LIVE_AURORA_OBJECT_COUNT
    || expectedNames.some((name) => !actualNames.has(name))) {
    throw new Error(`All ${LIVE_AURORA_OBJECT_COUNT} live Aurora objects must be classified before use`);
  }
}

export function buildLiveAuroraRepairPlan(report: LiveAuroraDriftReport): LiveAuroraRepairPlan {
  assertCompleteLiveAuroraInventory(report);
  const repairs = report.objects.filter((object) =>
    object.classification === 'MISSING_SAFE_ADDITIVE' ||
    object.classification === 'MISMATCHED_SAFE_REPAIR');
  const unsafe = report.objects.filter((object) =>
    object.classification === 'UNSAFE_REQUIRES_DATA_ACTION');
  // Preserve legacy relative order; new parents precede child columns/keys,
  // and every DDL statement is allowlisted before the first write.
  const rank = (o: DriftObjectResult) => o.kind === 'enum' ? 0 : o.kind === 'table' ? 1 : o.kind === 'column' ? 2
    : o.kind === 'primary_key' || o.kind === 'index' ? 3 : o.kind === 'foreign_key' ? 4 : o.kind === 'function' ? 5 : o.kind === 'trigger' ? 6 : 7;
  const extensionRepairs = repairs.filter((r) => RCM_SCHEMA_CONTRACTS.some((c) => c.object === r.object)).sort((a, b) => rank(a) - rank(b));
  return {
    repairs: [...repairs.filter((r) => !RCM_SCHEMA_CONTRACTS.some((c) => c.object === r.object)), ...extensionRepairs],
    blocked: unsafe.filter((object) => object.object === KNOWN_BLOCKED_RULE_VERSION_OBJECT),
    unexpectedUnsafe: unsafe.filter((object) => object.object !== KNOWN_BLOCKED_RULE_VERSION_OBJECT),
  };
}

const MEASURED_MINUTES_ADD_DDL = `ALTER TABLE service_order
ADD COLUMN IF NOT EXISTS measured_minutes integer GENERATED ALWAYS AS (
  CASE
    WHEN started_at IS NULL OR ended_at IS NULL THEN NULL
    ELSE floor(EXTRACT(EPOCH FROM (ended_at - started_at)) / 60)::integer
  END
) STORED`;

const MEASURED_MINUTES_CHECK_DDL = `ALTER TABLE service_order ADD CONSTRAINT chk_service_order_time_based_performed_requires_span
CHECK (
  NOT (is_time_based = true AND performed_at IS NOT NULL)
  OR (
    started_at IS NOT NULL
    AND ended_at IS NOT NULL
    AND ended_at >= started_at
    AND measured_minutes IS NOT NULL
  )
)`;

/** Returns only allowlisted DDL sourced from the committed canonical migrations. */
export function repairStatementsForDriftObject(object: DriftObjectResult): readonly string[] {
  if (object.classification !== 'MISSING_SAFE_ADDITIVE' &&
      object.classification !== 'MISMATCHED_SAFE_REPAIR') {
    throw new Error(`Drift object is not classified safe to repair: ${object.object}`);
  }
  if (RCM_SEED_PREREQUISITES.some((c) => c.object === object.object)) throw new Error('Verification-only core prerequisite cannot be repaired');
  const rcm = RCM_SCHEMA_CONTRACTS.find((c) => c.object === object.object);
  if (rcm?.kind === 'storage') {
    if (object.sourceMigration !== APPEAL_DRAFT_MIGRATION || object.repairDdlHash !== ddlHash('')
      || object.providedBy !== 'appeal.appeal_draft') throw new Error('Invalid appeal storage supplier');
    return [];
  }
  if (object.object === 'appeal.appeal_draft' && object.classification === 'MISMATCHED_SAFE_REPAIR') {
    if (object.sourceMigration !== APPEAL_DRAFT_MIGRATION || object.repairDdlHash !== ddlHash(APPEAL_DRAFT_CONVERSION_DDL)) {
      throw new Error('Appeal conversion source/hash changed');
    }
    return [APPEAL_DRAFT_CONVERSION_DDL];
  }
  if (object.object === 'provenance.model_invocation_id' && object.classification === 'MISMATCHED_SAFE_REPAIR') {
    if (object.sourceMigration !== PROVENANCE_UUID_MIGRATION || object.repairDdlHash !== ddlHash(PROVENANCE_UUID_GUARD_DDL)) throw new Error('Provenance conversion source/hash changed');
    return [...PROVENANCE_UUID_LOCK_STATEMENTS, PROVENANCE_UUID_GUARD_DDL];
  }
  if (rcm) {
    if (object.classification !== 'MISSING_SAFE_ADDITIVE' || object.sourceMigration !== rcm.sourceMigration
      || object.repairDdlHash !== ddlHash(rcm.statements.join(';\n'))) throw new Error(`RCM repair source/hash/classification changed: ${object.object}`);
    if (object.providedBy) {
      if (object.providedBy !== `table:${rcm.table}` || !['column', 'primary_key'].includes(rcm.kind)) throw new Error('Invalid table-supplied RCM repair');
      return [];
    }
    return rcm.statements;
  }
  if (object.object === MEASURED_MINUTES_OBJECT) {
    if (object.sourceMigration !== '20260907120000_wp_saif_ambient_reintegration') {
      throw new Error('measured_minutes repair source is not canonical');
    }
    return object.classification === 'MISMATCHED_SAFE_REPAIR'
      ? [
          'ALTER TABLE service_order DROP CONSTRAINT IF EXISTS chk_service_order_time_based_performed_requires_span',
          'ALTER TABLE service_order DROP COLUMN measured_minutes',
          MEASURED_MINUTES_ADD_DDL,
          MEASURED_MINUTES_CHECK_DDL,
        ]
      : [MEASURED_MINUTES_ADD_DDL];
  }
  const unique = LIVE_AURORA_UNIQUE_INDEXES.find((entry) => entry.object === object.object);
  if (unique) {
    if (object.sourceMigration !== unique.sourceMigration) {
      throw new Error(`Unique-index repair source is not canonical: ${object.object}`);
    }
    return [
      `CREATE UNIQUE INDEX "${unique.canonicalDatabaseName}" ON "${unique.table}"(${unique.columns.map((column) => `"${column}"`).join(', ')})`,
    ];
  }
  const definition = repairDefinitionFor(object.object);
  if (!definition || definition.sourceMigration !== object.sourceMigration) {
    throw new Error(`Column repair is not in the canonical allowlist: ${object.object}`);
  }
  if (object.repairDdlHash !== ddlHash(definition.ddl)) {
    throw new Error(`Column repair DDL hash changed: ${object.object}`);
  }
  return definition.statements;
}

export function compileLiveAuroraRepairStatements(repairs: readonly DriftObjectResult[]): string[] {
  for (const repair of repairs) {
    if (repair.object === 'storage:appeal.appeal_draft') {
      if (!repairs.some((r) => r.object === 'appeal.appeal_draft' && r.classification === repair.classification)) {
        throw new Error('Missing matching appeal column repair');
      }
      continue;
    }
    if (repair.providedBy && !repairs.some((r) => r.object === repair.providedBy && r.kind === 'table')) {
      throw new Error(`Missing supplying table repair for ${repair.object}`);
    }
  }
  return repairs.flatMap((repair) => [...repairStatementsForDriftObject(repair)]);
}

export function extractMeasuredMinutesExpression(migrationSql: string): string {
  const startMarker = 'ADD COLUMN IF NOT EXISTS measured_minutes integer GENERATED ALWAYS AS (';
  const start = migrationSql.indexOf(startMarker);
  if (start < 0) throw new Error('Canonical measured_minutes generated column not found');
  const expressionStart = start + startMarker.length;
  const tail = migrationSql.slice(expressionStart);
  const endMatch = /^\s*\)\s+STORED;/m.exec(tail);
  if (!endMatch || endMatch.index <= 0) {
    throw new Error('Canonical measured_minutes STORED terminator not found');
  }
  return tail.slice(0, endMatch.index).trim();
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export async function verifyLiveAuroraAuthoritativeSources(
  repositoryRoot = process.cwd(),
): Promise<{ objectCount: number; canonicalMeasuredMinutesExpression: string; schemaSha256: string }> {
  if (LIVE_AURORA_COLUMN_OBJECTS.length !== 45 || LIVE_AURORA_UNIQUE_INDEXES.length !== 2) {
    throw new Error('Live Aurora drift inventory must contain exactly 45 columns plus 2 indexes plus 1 generated column');
  }
  await verifyRcmSchemaSources(repositoryRoot);
  await verifySeedPrerequisiteSources(repositoryRoot);
  await verifyProvenanceUuidMigration(repositoryRoot);
  const appealMigration = await readFile(resolve(repositoryRoot, 'prisma/migrations', APPEAL_DRAFT_MIGRATION, 'migration.sql'), 'utf8');
  if (!appealMigration.split(/\r?\n/).includes(APPEAL_DRAFT_CONVERSION_DDL)) {
    throw new Error('Exact committed appeal JSONB conversion DDL changed');
  }

  const schemaPath = resolve(repositoryRoot, 'prisma/schema.prisma');
  const schema = await readFile(schemaPath, 'utf8');
  const schemaSha256 = createHash('sha256')
    .update(schema.replace(/\r\n/g, '\n'))
    .digest('hex');
  if (schemaSha256 !== AUTHORITATIVE_SCHEMA_SHA256) {
    throw new Error('Authoritative Prisma schema SHA-256 changed');
  }
  for (const expected of LIVE_AURORA_UNIQUE_INDEXES) {
    const fields = expected.logicalName === 'uniq_rule_tenant_code'
      ? 'tenantId,\\s*code'
      : 'ruleId,\\s*version';
    const declaration = new RegExp(
      `@@unique\\(\\[${fields}\\],\\s*name:\\s*"${escapeRegex(expected.logicalName)}"\\)`,
    );
    if (!declaration.test(schema)) {
      throw new Error(`Prisma unique contract ${expected.logicalName} is absent or changed`);
    }
  }

  for (const object of [...LIVE_AURORA_COLUMN_OBJECTS, MEASURED_MINUTES_OBJECT]) {
    const definition = repairDefinitionFor(object);
    if (!definition || definition.kind !== 'column') {
      throw new Error(`Canonical repair registry entry missing for ${object}`);
    }
    const migrationPath = resolve(
      repositoryRoot,
      'prisma/migrations',
      definition.sourceMigration,
      'migration.sql',
    );
    const migration = await readFile(migrationPath, 'utf8');
    const [table, column] = tableAndColumn(object);
    const model = Prisma.dmmf.datamodel.models.find((candidate) => candidate.dbName === table);
    const field = model?.fields.find(
      (candidate) => candidate.kind !== 'object'
        && (candidate.dbName ?? candidate.name) === column,
    );
    if (!model || !field) {
      throw new Error(`Authoritative Prisma schema does not map ${object}`);
    }
    if (!new RegExp(`(?:"${escapeRegex(column)}"|\\b${escapeRegex(column)}\\b)`, 'i').test(migration)) {
      throw new Error(`Source migration does not define ${object}`);
    }
  }

  for (const expected of LIVE_AURORA_UNIQUE_INDEXES) {
    const migration = await readFile(
      resolve(repositoryRoot, 'prisma/migrations', expected.sourceMigration, 'migration.sql'),
      'utf8',
    );
    const canonicalDdl = `CREATE UNIQUE INDEX "${expected.canonicalDatabaseName}" ON "${expected.table}"(${expected.columns.map((column) => `"${column}"`).join(', ')});`;
    if (!normalizedSql(migration).includes(normalizedSql(canonicalDdl))) {
      throw new Error(`Committed migration unique index definition changed for ${expected.logicalName}`);
    }
  }

  const measuredMigration = await readFile(
    resolve(
      repositoryRoot,
      'prisma/migrations/20260907120000_wp_saif_ambient_reintegration/migration.sql',
    ),
    'utf8',
  );
  const canonicalMeasuredMinutesExpression = extractMeasuredMinutesExpression(measuredMigration);
  const canonicalSourceExpression = `CASE
    WHEN started_at IS NULL OR ended_at IS NULL THEN NULL
    ELSE floor(EXTRACT(EPOCH FROM (ended_at - started_at)) / 60)::integer
  END`;
  if (normalizeGeneratedExpression(canonicalMeasuredMinutesExpression)
    !== normalizeGeneratedExpression(canonicalSourceExpression)) {
    throw new Error('Committed measured_minutes generated expression changed');
  }
  return {
    objectCount: LIVE_AURORA_OBJECT_COUNT,
    canonicalMeasuredMinutesExpression,
    schemaSha256,
  };
}
