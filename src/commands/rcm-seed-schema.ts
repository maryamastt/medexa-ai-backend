import { RCM_SEED_GAP_CONTRACTS } from './rcm-seed-required-schema';
import { provenanceConversionSafe, PROVENANCE_UUID_GUARD_DDL, PROVENANCE_UUID_MIGRATION } from './provenance-uuid-repair';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { APPEAL_DRAFT_CONVERSION_DDL, APPEAL_DRAFT_MIGRATION, repairDefinitionFor, ddlHash, type SchemaColumnRow } from './live-demo-schema';
import type { DriftObjectResult, LiveAuroraCatalogSnapshot } from './live-aurora-drift';
import { RCM_BASELINE_TABLE_DDL, RCM_EXTRA_COLUMN_DDL, RCM_FOREIGN_KEY_DDL, RCM_INDEX_DDL, RCM_GUARD_FUNCTION_DDL, RCM_GUARD_TRIGGER_DDL } from './rcm-seed-schema-ddl';

const BASELINE = '0_squashed_baseline';
const SAIF = '20260907120000_wp_saif_ambient_reintegration';
const RLS = '20260826000000_enable_rls';
const STRUCTURED_APPEAL = '20260909150000_structured_appeal_draft';
export const RCM_TABLES = Object.keys(RCM_BASELINE_TABLE_DDL);
export type RcmContract = {
  object: string; kind: 'table' | 'column' | 'foreign_key' | 'primary_key' | 'index' | 'enum' | 'check' | 'security' | 'function' | 'trigger' | 'storage';
  table: string; name: string; sourceMigration: string; statements: string[];
  columnSql?: string; columns?: string[]; referenceTable?: string; referenceColumn?: string;
  onDelete?: string; onUpdate?: string; unique?: boolean; expression?: string;
  sourceText?: string; functionName?: string; triggerType?: number;
};
export type RcmConstraintRow = {
  table_name: string; constraint_name: string; constraint_type: string;
  columns: string[]; foreign_table: string | null; foreign_schema: string | null; foreign_columns: string[];
  on_delete: string; on_update: string; validated: boolean; deferrable: boolean;
  definition: string;
};
export type RcmDataProbe = { object: string; violation_count: bigint | number; visibility_authoritative: boolean };
export type RcmSecurityRow = {
  catalog_authoritative?: boolean; can_manage?: boolean;
  table_name: string; enabled: boolean; forced: boolean; policy_count: number;
  policy_name: string | null; command: string | null; roles: string[]; permissive: boolean | null;
  using_expression: string | null; check_expression: string | null;
};

// Preserve quoted literal content; whitespace removal inside literals could hide drift.
export function canonicalRcmSql(sql: string | null | undefined): string {
  return (sql ?? '').match(/'(?:''|[^'])*'|"(?:""|[^"])*"|\w+|[^\s]/g)
    ?.map((token) => token.startsWith("'") || token.startsWith('"') ? token : token.toLowerCase()).join('') ?? '';
}
function column(table: string, name: string, definition: string): RcmContract {
  return { object: `${table}.${name}`, kind: 'column', table, name, sourceMigration: BASELINE,
    columnSql: definition, statements: [`ALTER TABLE "${table}" ADD COLUMN "${name}" ${definition}`] };
}

export const RCM_SCHEMA_CONTRACTS: readonly RcmContract[] = (() => {
  const contracts: RcmContract[] = [
    // This storage guard shares the canonical column classification; the column owns DDL.
    { object: 'storage:appeal.appeal_draft', kind: 'storage', table: 'appeal', name: 'appeal_draft',
      sourceMigration: STRUCTURED_APPEAL, statements: [],
      sourceText: 'ALTER TABLE "appeal" ALTER COLUMN "appeal_draft" TYPE jsonb USING "appeal_draft"::jsonb;' },
    { object: 'enum:QueryStatus', kind: 'enum', table: '', name: 'QueryStatus', sourceMigration: BASELINE,
      statements: [`CREATE TYPE "QueryStatus" AS ENUM ('Open', 'Closed')`] },
    { object: 'enum:QueryStatus.Answered', kind: 'enum', table: '', name: 'Answered', sourceMigration: SAIF,
      statements: [`ALTER TYPE "QueryStatus" ADD VALUE IF NOT EXISTS 'Answered'`] },
  ];
  for (const [table, ddl] of Object.entries(RCM_BASELINE_TABLE_DDL)) {
    contracts.push({ object: `table:${table}`, kind: 'table', table, name: table, sourceMigration: BASELINE, statements: [ddl] });
    for (const match of ddl.matchAll(/^    "(\w+)" (.*?)(?:,)?$/gm)) contracts.push(column(table, match[1], match[2]));
    contracts.push({ object: `primary:${table}.${table}_pkey`, kind: 'primary_key', table, name: `${table}_pkey`,
      columns: ['id'], unique: true, sourceMigration: BASELINE,
      statements: [`ALTER TABLE "${table}" ADD CONSTRAINT "${table}_pkey" PRIMARY KEY ("id")`] });
  }
  for (const ddl of RCM_EXTRA_COLUMN_DDL) {
    const match = /^ALTER TABLE "(\w+)" ADD COLUMN "(\w+)" (.*);$/.exec(ddl)!;
    contracts.push(column(match[1], match[2], match[3]));
  }
  for (const ddl of RCM_FOREIGN_KEY_DDL) {
    const m = /^ALTER TABLE "(\w+)" ADD CONSTRAINT "(\w+)" FOREIGN KEY \("(\w+)"\) REFERENCES "(\w+)"\("(\w+)"\) ON DELETE (.*?) ON UPDATE (.*?);$/.exec(ddl)!;
    contracts.push({ object: `fk:${m[1]}.${m[2]}`, kind: 'foreign_key', table: m[1], name: m[2],
      columns: [m[3]], referenceTable: m[4], referenceColumn: m[5], onDelete: m[6], onUpdate: m[7], sourceMigration: BASELINE, statements: [ddl] });
  }
  for (const ddl of RCM_INDEX_DDL) {
    const m = /^CREATE (UNIQUE )?INDEX "(\w+)" ON "(\w+)"\((.*?)\);$/.exec(ddl)!;
    contracts.push({ object: `index:${m[3]}.${m[2]}`, kind: 'index', table: m[3], name: m[2],
      columns: [...m[4].matchAll(/"(\w+)"/g)].map((entry) => entry[1]), unique: Boolean(m[1]), sourceMigration: BASELINE, statements: [ddl] });
  }
  for (const [name, expression] of [
    ['chk_documentation_query_answered_fields', "status::text <> 'Answered' OR (response_note_id IS NOT NULL AND responded_at IS NOT NULL)"],
    ['chk_documentation_query_closed_fields', "status::text <> 'Closed' OR closed_at IS NOT NULL"],
  ]) contracts.push({ object: `check:documentation_query.${name}`, kind: 'check', table: 'documentation_query', name,
    sourceMigration: SAIF, expression, statements: [`ALTER TABLE documentation_query ADD CONSTRAINT ${name} CHECK (${expression})`] });
  for (const table of RCM_TABLES) contracts.push({ object: `security:${table}.tenant_isolation`, kind: 'security', table,
    name: 'tenant_isolation', sourceMigration: RLS, statements: [
      `ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY`, `ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY`,
      `CREATE POLICY "tenant_isolation" ON "${table}" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid)`,
    ] });
  for (const ddl of RCM_GUARD_FUNCTION_DDL) {
    const name = /FUNCTION (\w+)/.exec(ddl)![1];
    contracts.push({ object: `function:${name}`, kind: 'function', table: '', name, sourceMigration: SAIF,
      sourceText: ddl, expression: ddl.split('$$')[1].trim(), statements: [ddl.replace('CREATE OR REPLACE FUNCTION', 'CREATE FUNCTION')] });
  }
  for (const ddl of RCM_GUARD_TRIGGER_DDL) {
    const name = /TRIGGER (\w+)/.exec(ddl)![1];
    const table = /ON "(\w+)"/.exec(ddl)![1];
    const functionName = /PROCEDURE (\w+)/.exec(ddl)![1];
    contracts.push({ object: `trigger:${table}.${name}`, kind: 'trigger', table, name, functionName,
      triggerType: ddl.includes('BEFORE UPDATE') ? 19 : 11, sourceMigration: SAIF, statements: [ddl] });
  }
  return [...contracts, ...RCM_SEED_GAP_CONTRACTS];
})();
export const RCM_SCHEMA_OBJECT_COUNT = RCM_SCHEMA_CONTRACTS.length;

export function rcmColumnShape(contract: RcmContract): SchemaColumnRow {
  const sql = contract.columnSql!;
  const type = /^("QueryStatus"|\w+)(?:\((\d+)(?:,(\d+))?\))?(\[\])?/.exec(sql)!;
  const udts: Record<string, string> = { UUID: 'uuid', TEXT: 'text', VARCHAR: 'varchar', TIMESTAMP: 'timestamp',
    DECIMAL: 'numeric', INTEGER: 'int4', BOOLEAN: 'bool', JSONB: 'jsonb', BYTEA: 'bytea', '"QueryStatus"': 'QueryStatus' };
  const udt = type[4] ? '_text' : udts[type[1]];
  if (!udt) throw new Error(`Unsupported committed column type: ${contract.object}`);
  const rawDefault = / DEFAULT (.*)$/.exec(sql)?.[1] ?? null;
  const defaultValue = rawDefault === 'CURRENT_TIMESTAMP' ? 'CURRENT_TIMESTAMP'
    : rawDefault?.startsWith("'") ? `${rawDefault}::${udt === 'varchar' ? 'character varying' : udt === 'QueryStatus' ? '"QueryStatus"' : udt}` : rawDefault;
  return { table_name: contract.table, column_name: contract.name, data_type: udt, udt_name: udt,
    udt_schema: udt === 'QueryStatus' ? 'public' : 'pg_catalog', domain_name: null, is_identity: 'NO',
    is_nullable: sql.includes('NOT NULL') ? 'NO' : 'YES', column_default: defaultValue,
    character_maximum_length: udt === 'varchar' ? Number(type[2]) : null,
    datetime_precision: udt === 'timestamp' ? Number(type[2]) : null,
    numeric_precision: udt === 'numeric' ? Number(type[2]) : null,
    numeric_scale: udt === 'numeric' ? Number(type[3]) : null, is_generated: 'NEVER' };
}
export function rcmColumnMatches(contract: RcmContract, row: SchemaColumnRow): boolean {
  if (RCM_SEED_GAP_CONTRACTS.some((c) => c.object === contract.object) && (row.is_identity !== 'NO' || row.domain_name !== null)) return false;
  if (contract.object === 'provenance.model_invocation_id' && row.domain_name !== null) return false;
  const expected = rcmColumnShape(contract);
  const defaults = [expected.column_default];
  if (expected.column_default === 'CURRENT_TIMESTAMP') defaults.push('now()');
  if (expected.udt_name === '_text') defaults.push("'{}'::text[]");
  if (expected.udt_name === 'numeric' && expected.column_default != null) defaults.push(`(${expected.column_default})`);
  return row.udt_name === expected.udt_name && row.udt_schema === expected.udt_schema && row.is_nullable === expected.is_nullable
    && row.is_generated === 'NEVER'
    && defaults.some((value) => canonicalRcmSql(row.column_default) === canonicalRcmSql(value))
    && ['character_maximum_length', 'datetime_precision', 'numeric_precision', 'numeric_scale'].every((field) => {
      const key = field as keyof SchemaColumnRow;
      return expected[key] == null || row[key] != null && Number(row[key]) === Number(expected[key]);
    });
}

/** One physical contract shared by the legacy column and seed storage guard. */
export function classifyAppealDraft(snapshot: LiveAuroraCatalogSnapshot): DriftObjectResult {
  const definition = repairDefinitionFor('appeal.appeal_draft')!;
  const actual = snapshot.columns.find((c) => c.table_name === 'appeal' && c.column_name === 'appeal_draft');
  const result: DriftObjectResult = { object: 'appeal.appeal_draft', kind: 'column',
    classification: 'UNSAFE_REQUIRES_DATA_ACTION', sourceMigration: APPEAL_DRAFT_MIGRATION,
    repairDdlHash: ddlHash(definition.ddl), actualDatabaseName: actual ? 'appeal_draft' : null,
    reason: 'Parent/column shape or authoritative JSONB input validation is not proven' };
  if (!snapshot.tables.includes('appeal') || snapshot.rcmRelations?.some((r) => r.name === 'appeal' && !['r', 'p'].includes(r.kind))) return result;
  if (!actual) return { ...result, classification: 'MISSING_SAFE_ADDITIVE', reason: 'Existing parent supports nullable JSONB addition' };
  if (definition.postcheck(actual)) return { ...result, classification: 'PRESENT_COMPLIANT', reason: 'Exact nullable JSONB storage with no default' };
  const proof = snapshot.appealDraftSafety;
  if (actual.udt_name === 'text' && definition.postcheck({ ...actual, udt_name: 'jsonb' })
    && snapshot.tableSafety.some((p) => p.table_name === 'appeal' && p.visibility_authoritative === true)
    && proof?.visibility_authoritative === true && proof.validation_supported === true
    && (proof.invalid_json_count === 0n || proof.invalid_json_count === 0)) {
    return { ...result, classification: 'MISMATCHED_SAFE_REPAIR', repairDdlHash: ddlHash(APPEAL_DRAFT_CONVERSION_DDL),
      reason: 'Authoritative full-table probe proves invalid_json_count=0 for JSONB input; exact committed ALTER only' };
  }
  return { ...result, reason: `${result.reason}; invalid_json_count=${proof?.invalid_json_count ?? 'UNAVAILABLE'}` };
}

export function classifyRcmSeedSchema(snapshot: LiveAuroraCatalogSnapshot): DriftObjectResult[] {
  const columns = new Map(snapshot.columns.map((c) => [`${c.table_name}.${c.column_name}`, c]));
  const names = new Set(snapshot.tables);
  const byObject = new Map(RCM_SCHEMA_CONTRACTS.map((c) => [c.object, c]));
  const safeProbe = (object: string) => snapshot.rcmData?.some((p) => p.object === object
    && p.visibility_authoritative === true && String(p.violation_count) === '0') === true;
  const empty = (table: string) => snapshot.tableSafety.some((p) => p.table_name === table
    && p.visibility_authoritative === true && String(p.row_count) === '0');
  const enumLabels = snapshot.rcmEnums?.find((e) => e.type_name === 'QueryStatus')?.labels;
  const enumSafe = snapshot.rcmEnums !== undefined && (!enumLabels || enumLabels.join(',') === 'Open,Closed' || enumLabels.join(',') === 'Open,Closed,Answered');
  const visible = (table: string) => snapshot.tableSafety.some((p) => p.table_name === table && p.visibility_authoritative === true);
  const indexKey = (table: string, cols: string[]) => snapshot.indexes.some((i) => i.table_name === table
    && i.is_unique && i.is_valid && i.canonical_semantics === true && i.predicate === null && i.expressions === null
    && !i.nulls_not_distinct && i.key_columns.join(',') === cols.join(','));
  const creatable = (table: string, seen = new Set<string>()): boolean => {
    if (snapshot.rcmRelations?.some((r) => r.name === table && !['r', 'p'].includes(r.kind))) return false;
    if (names.has(table)) return true;
    if (!RCM_TABLES.includes(table) || seen.has(table) || !snapshot.canBypassRls || !enumSafe) return false;
    const next = new Set(seen).add(table);
    return RCM_SCHEMA_CONTRACTS.filter((c) => c.kind === 'foreign_key' && c.table === table).every((fk) => {
      if (!names.has(fk.referenceTable!)) return creatable(fk.referenceTable!, next);
      const ref = columns.get(`${fk.referenceTable}.${fk.referenceColumn}`);
      return ref?.udt_name === 'uuid' && ref.is_nullable === 'NO' && indexKey(fk.referenceTable!, [fk.referenceColumn!]);
    });
  };
  const conversionSafe = provenanceConversionSafe(snapshot);
  const columnSafe = (table: string, name: string): boolean => {
    if (table === 'provenance' && name === 'model_invocation_id' && conversionSafe) return true;
    const contract = byObject.get(`${table}.${name}`);
    const actual = columns.get(`${table}.${name}`);
    if (actual) return contract ? rcmColumnMatches(contract, actual) : actual.udt_name === 'uuid';
    if (!names.has(table)) return creatable(table);
    if (!contract) return false;
    const shape = rcmColumnShape(contract);
    return (shape.udt_name !== 'QueryStatus' || enumSafe)
      && (shape.is_nullable === 'YES' || shape.column_default !== null || empty(table));
  };
  return RCM_SCHEMA_CONTRACTS.map((c): DriftObjectResult => {
    const answer = (classification: DriftObjectResult['classification'], reason: string, actualName: string | null = null, providedBy?: string): DriftObjectResult => ({
      object: c.object, kind: c.kind, classification, sourceMigration: c.sourceMigration,
      repairDdlHash: ddlHash(c.statements.join(';\n')), actualDatabaseName: actualName, reason, providedBy,
    });
    const unsafe = (why: string) => answer('UNSAFE_REQUIRES_DATA_ACTION', why);
    const present = () => answer('PRESENT_COMPLIANT', 'Exact committed physical semantics match', c.name);
    const missing = (providedBy?: string) => answer('MISSING_SAFE_ADDITIVE', providedBy
      ? `Complete committed table DDL supplies this object: ${providedBy}` : 'Committed additive DDL and all required safety/dependency probes passed', null, providedBy);
    if (c.kind === 'storage') {
      const result = classifyAppealDraft(snapshot);
      return { ...result, object: c.object, kind: 'storage', repairDdlHash: ddlHash(''),
        providedBy: ['MISSING_SAFE_ADDITIVE', 'MISMATCHED_SAFE_REPAIR'].includes(result.classification)
          ? 'appeal.appeal_draft' : undefined };
    }
    if (c.kind === 'enum') {
      if (!enumSafe) return unsafe('QueryStatus labels/order differ from committed migrations; no enum normalization');
      if (c.name === 'QueryStatus') return enumLabels ? present() : missing();
      return enumLabels?.includes('Answered') ? present() : missing();
    }
    if (c.kind === 'function') {
      if (!snapshot.rcmFunctions) return unsafe('Function catalog evidence absent');
      const actual = snapshot.rcmFunctions.find((f) => f.name === c.name && f.argument_count === 0);
      if (actual) return actual.language === 'plpgsql' && actual.return_type === 'trigger' && !actual.security_definer
        && actual.configuration === null && canonicalRcmSql(actual.body) === canonicalRcmSql(c.expression) ? present() : unsafe('Existing guard function differs; never replace it');
      return missing();
    }
    if (c.kind === 'table') return creatable(c.table) ? names.has(c.table) ? present() : missing()
      : unsafe('Missing parent table requires complete committed DDL, safe referenced UUID keys, enum dependencies and authoritative post-RLS visibility');
    if (!creatable(c.table)) return unsafe('Parent table/dependencies cannot be safely created');
    const parentMissing = !names.has(c.table);
    if (c.kind === 'trigger') {
      if (!snapshot.rcmTriggers || !snapshot.rcmFunctions) return unsafe('Trigger/function catalog evidence absent');
      const actual = snapshot.rcmTriggers.find((t) => t.table_name === c.table && t.name === c.name);
      const func = snapshot.rcmFunctions.find((f) => f.name === c.functionName && f.argument_count === 0);
      const contract = byObject.get(`function:${c.functionName}`)!;
      if (func && (func.language !== 'plpgsql' || func.return_type !== 'trigger' || func.security_definer
        || func.configuration !== null || canonicalRcmSql(func.body) !== canonicalRcmSql(contract.expression))) return unsafe('Guard function differs');
      if (actual) return actual.trigger_type === c.triggerType && actual.enabled === 'O' && actual.function_name === c.functionName
        && actual.function_schema === 'public' && !actual.has_condition && actual.argument_count === 0 ? present() : unsafe('Existing immutability trigger differs');
      return missing();
    }
    if (c.kind === 'column') {
      const actual = columns.get(c.object);
      if (actual) {
        if (rcmColumnMatches(c, actual)) return present();
        if (c.object === 'provenance.model_invocation_id') {
          if (conversionSafe) return { ...answer('MISMATCHED_SAFE_REPAIR', 'Reviewed UUID migration and authoritative values, references, ownership and dependency proofs permit guarded conversion'), sourceMigration: PROVENANCE_UUID_MIGRATION, repairDdlHash: ddlHash(PROVENANCE_UUID_GUARD_DDL) };
          const proof = snapshot.provenanceInvocationSafety;
          return unsafe(`Canonical nullable pg_catalog UUID without default; actual=${actual.udt_schema ?? 'UNAVAILABLE'}.${actual.udt_name}, nullable=${actual.is_nullable}, default=${actual.column_default === null ? 'absent' : 'present'}. Reviewed TEXT-to-UUID conversion requires complete authority, shape, value, key and dependency proofs; invalid_uuid_count=${proof?.invalid_uuid_count ?? 'UNAVAILABLE'}, non_null_count=${proof?.non_null_count ?? 'UNAVAILABLE'}, orphan_count=${proof?.orphan_count ?? 'UNAVAILABLE'}, visibility_authoritative=${proof?.visibility_authoritative === true}`);
        }
        return unsafe('Present type/default/nullability/precision differs; no data-safe alteration is authorized');
      }
      return columnSafe(c.table, c.name) ? missing(parentMissing ? `table:${c.table}` : undefined)
        : unsafe('NOT NULL without a safe default requires authoritative proof of an empty table');
    }
    if (c.kind === 'security') {
      const securityRows = snapshot.rcmSecurity?.filter((s) => s.table_name === c.table);
      const security = securityRows?.length === 1 ? securityRows[0] : undefined;
      if (!parentMissing && security?.catalog_authoritative !== true) return unsafe('RLS/policy catalog evidence absent or non-authoritative');
      const predicate = "(tenant_id = (current_setting('app.tenant_id'::text))::uuid)";
      if (security?.enabled && security.forced && security.policy_count === 1 && security.policy_name === 'tenant_isolation'
        && security.command === '*' && security.permissive && security.roles.join(',') === 'public'
        && canonicalRcmSql(security.using_expression) === canonicalRcmSql(predicate) && security.check_expression === null) return present();
      if (parentMissing) return snapshot.canBypassRls && columnSafe(c.table, 'tenant_id') ? missing() : unsafe('New-table RLS dependencies are not proven');
      const absent = security?.policy_count === 0 && security.policy_name === null && security.command === null
        && security.permissive === null && security.roles.length === 0
        && security.using_expression === null && security.check_expression === null
        && typeof security.enabled === 'boolean' && typeof security.forced === 'boolean';
      if (!absent) return unsafe('Existing or incomplete policy/RLS semantics differ; policy replacement is not additive');
      return security.can_manage === true && columnSafe(c.table, 'tenant_id') ? missing()
        : unsafe('Missing RLS requires authoritative catalog evidence, effective ownership and canonical tenant_id');
    }
    const actualConstraint = snapshot.rcmConstraints?.find((r) => r.table_name === c.table && r.constraint_name === c.name);
    if (c.kind === 'foreign_key') {
      if (c.object === 'fk:provenance.provenance_model_invocation_id_fkey') {
        const referenceReady = !names.has('model_invocation_log') ? creatable('model_invocation_log')
          : columnSafe('model_invocation_log', 'id') && columns.get('model_invocation_log.id')?.domain_name === null && snapshot.indexes.some((i) => i.table_name === 'model_invocation_log'
            && i.is_unique && i.is_valid && i.is_immediate === true && i.canonical_semantics === true
            && i.predicate === null && i.expressions === null && !i.nulls_not_distinct && i.key_columns.join(',') === 'id');
        if (!columnSafe('provenance', 'model_invocation_id') || !referenceReady) {
          return unsafe('Provenance FK requires canonical UUID columns and a valid immediate referenced unique key');
        }
        const newColumn = !columns.has('provenance.model_invocation_id');
        if (!actualConstraint && !parentMissing && !newColumn && !safeProbe(c.object) && !conversionSafe) {
          return unsafe('Provenance FK requires an authoritative zero-orphan probe; unknown or nonzero is unsafe');
        }
      }
      const action: Record<string, string> = { CASCADE: 'c', RESTRICT: 'r', 'SET NULL': 'n', 'NO ACTION': 'a' };
      if (actualConstraint) return actualConstraint.constraint_type === 'f' && actualConstraint.validated && !actualConstraint.deferrable
        && actualConstraint.columns.join(',') === c.columns!.join(',') && actualConstraint.foreign_schema === 'public'
        && actualConstraint.foreign_table === c.referenceTable && actualConstraint.foreign_columns.join(',') === c.referenceColumn
        && actualConstraint.on_delete === action[c.onDelete!] && actualConstraint.on_update === action[c.onUpdate!] ? present()
        : unsafe('Existing FK definition/actions/validation differ');
      const refReady = creatable(c.referenceTable!) && columnSafe(c.referenceTable!, c.referenceColumn!)
        && (!names.has(c.referenceTable!) || indexKey(c.referenceTable!, [c.referenceColumn!]));
      const childReady = columnSafe(c.table, c.columns![0]);
      const newNullable = !columns.has(`${c.table}.${c.columns![0]}`)
        && byObject.get(`${c.table}.${c.columns![0]}`)?.columnSql === 'UUID';
      return refReady && childReady && (parentMissing || visible(c.table)) && (!names.has(c.referenceTable!) || visible(c.referenceTable!))
        && (parentMissing || safeProbe(c.object) || empty(c.table) || newNullable || c.object === 'fk:provenance.provenance_model_invocation_id_fkey' && conversionSafe)
        ? missing() : unsafe('FK needs authoritative zero-orphan proof on both sides and a valid referenced unique key');
    }
    if (c.kind === 'check') {
      const expected = c.name.includes('answered')
        ? "CHECK ((((status)::text <> 'Answered'::text) OR ((response_note_id IS NOT NULL) AND (responded_at IS NOT NULL))))"
        : "CHECK ((((status)::text <> 'Closed'::text) OR (closed_at IS NOT NULL)))";
      if (actualConstraint) return actualConstraint.constraint_type === 'c' && actualConstraint.validated
        && canonicalRcmSql(actualConstraint.definition) === canonicalRcmSql(expected) ? present() : unsafe('Existing CHECK expression/validation differs');
      return ['status', 'response_note_id', 'responded_at', 'closed_at'].every((name) => columnSafe(c.table, name))
        && (parentMissing || safeProbe(c.object) || empty(c.table)) ? missing() : unsafe('CHECK creation requires authoritative zero-violation proof');
    }
    if (!c.columns!.every((name) => columnSafe(c.table, name))) return unsafe('Index/key columns are absent or mismatched');
    if (c.kind === 'primary_key' && actualConstraint) return actualConstraint.constraint_type === 'p' && actualConstraint.validated
      && !actualConstraint.deferrable && actualConstraint.columns.join(',') === 'id' && indexKey(c.table, ['id']) ? present() : unsafe('Existing primary key differs');
    if (c.kind === 'index') {
      const match = snapshot.indexes.find((i) => i.table_name === c.table && i.is_unique === c.unique && i.is_valid
        && i.canonical_semantics === true && !i.nulls_not_distinct && i.predicate === null && i.expressions === null
        && i.key_columns.join(',') === c.columns!.join(','));
      if (match) return answer('PRESENT_COMPLIANT', 'Committed index semantics match (physical name may differ)', match.index_name);
    }
    if (snapshot.indexes.some((i) => i.index_name === c.name)) return unsafe('Physical index name exists with different semantics');
    if (c.kind === 'primary_key' && snapshot.rcmConstraints?.some((r) => r.table_name === c.table && r.constraint_type === 'p')) return unsafe('Another primary key already exists');
    if (c.unique && !parentMissing && !safeProbe(c.object)) return unsafe('Unique/primary key creation requires authoritative zero duplicates/null-key proof');
    return missing(parentMissing && c.kind === 'primary_key' ? `table:${c.table}` : undefined);
  });
}

export async function verifyRcmSchemaSources(root: string): Promise<void> {
  if (RCM_SCHEMA_CONTRACTS.length !== RCM_SCHEMA_OBJECT_COUNT
    || new Set(RCM_SCHEMA_CONTRACTS.map((c) => c.object)).size !== RCM_SCHEMA_OBJECT_COUNT) {
    throw new Error(`Expected exactly ${RCM_SCHEMA_OBJECT_COUNT} unique RCM extension contracts`);
  }
  const sources = new Map<string, string>();
  for (const migration of [BASELINE, SAIF, RLS, STRUCTURED_APPEAL]) sources.set(migration,
    await readFile(resolve(root, 'prisma/migrations', migration, 'migration.sql'), 'utf8'));
  for (const c of RCM_SCHEMA_CONTRACTS) {
    const source = sources.get(c.sourceMigration)!;
    const excerpt = c.kind === 'column' ? `"${c.name}" ${c.columnSql}` : c.sourceText ?? c.statements.join(';\n');
    const tableBlock = c.kind === 'column' ? source.match(new RegExp(`CREATE TABLE "${c.table}" \\([\\s\\S]*?\\n\\);`))?.[0] ?? '' : source;
    if (c.kind === 'column') {
      if (c.sourceText) {
        if (!canonicalRcmSql(source).includes(canonicalRcmSql(c.sourceText))) throw new Error(`Committed RCM additive source changed: ${c.object}`);
        continue;
      }
      const declaration = tableBlock.match(new RegExp(`^\\s*"${c.name}" (.*?)(?:,)?$`, 'm'))?.[1];
      if (declaration === undefined || canonicalRcmSql(declaration) !== canonicalRcmSql(c.columnSql)) {
        throw new Error(`Committed RCM column definition changed: ${c.object}`);
      }
      continue;
    }
    if (!canonicalRcmSql(tableBlock).includes(canonicalRcmSql(excerpt))) {
      // PK clauses and check whitespace have the same token sequence, but the
      // ALTER TABLE prefix for a PK is synthesized from an inline baseline PK.
      if (c.kind === 'primary_key' && source.includes(`CONSTRAINT "${c.name}" PRIMARY KEY ("id")`)) continue;
      throw new Error(`Committed RCM schema source changed: ${c.object}`);
    }
  }
}
