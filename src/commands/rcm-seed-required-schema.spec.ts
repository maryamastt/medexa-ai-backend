import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildSeedManifest } from './seed-rcm-mock-data';
import { LIVE_AURORA_COLUMN_OBJECTS, LIVE_AURORA_OBJECT_COUNT, LIVE_AURORA_UNIQUE_INDEXES,
  MEASURED_MINUTES_OBJECT, classifyLiveAuroraDrift, type LiveAuroraCatalogSnapshot } from './live-aurora-drift';
import { RCM_SCHEMA_CONTRACTS, canonicalRcmSql, classifyRcmSeedSchema, rcmColumnShape } from './rcm-seed-schema';
import { RCM_SEED_GAP_CONTRACTS, RCM_SEED_PREREQUISITES, RCM_SEED_REPORTED_GAP_DEFINITIONS,
  type SeedPrerequisite } from './rcm-seed-required-schema';
import { classifySeedPrerequisites, seedCheckExpressionTree, seedPrerequisiteColumnMatches,
  seedPrerequisiteColumnShape, verifySeedPrerequisiteSources } from './rcm-seed-prerequisites';

const baseline = readFileSync(resolve('prisma/migrations/0_squashed_baseline/migration.sql'), 'utf8');
const baselineTables = [...baseline.matchAll(/CREATE TABLE "(\w+)" \(([\s\S]*?)\n\);/g)];
// Prisma 7's runtime DMMF omits key/nullability metadata. Read the checked-in
// source, without invoking generation, migration or any database connection.
const prismaSource = readFileSync(resolve('prisma/schema.prisma'), 'utf8');
const prismaModels = [...prismaSource.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)].map((match) => ({
  name: match[1], dbName: /@@map\("([^"]+)"\)/.exec(match[2])?.[1],
  uniqueFields: [...match[2].matchAll(/@@unique\(\[([^\]]+)\]/g)].map((m) => m[1].split(',').map((s) => s.trim())),
  fields: [...match[2].matchAll(/^\s+(\w+)\s+([\w?\[\]]+)([^\r\n]*)/gm)].map((m) => ({
    name: m[1], type: m[2].replace(/[?\[\]]/g, ''), dbName: /@map\("([^"]+)"\)/.exec(m[3])?.[1],
    isRequired: !m[2].includes('?'), isUnique: /@unique\b/.test(m[3]), isId: /@id\b/.test(m[3]),
    relationFromFields: /fields:\s*\[([^\]]+)\]/.exec(m[3])?.[1].split(',').map((s) => s.trim()),
    relationToFields: /references:\s*\[([^\]]+)\]/.exec(m[3])?.[1].split(',').map((s) => s.trim()),
  })),
}));
const manifest = buildSeedManifest();
const seededTables = new Set(manifest.map((r) => r.table));
const seededColumns = new Set(manifest.flatMap((r) => [r.values, ...r.identities].flatMap((v) => Object.keys(v).map((c) => `${r.table}.${c}`))));
seededColumns.add(MEASURED_MINUTES_OBJECT);
const allContracts = [...RCM_SCHEMA_CONTRACTS, ...RCM_SEED_PREREQUISITES];

function fixture(): LiveAuroraCatalogSnapshot {
  const tables = [...seededTables];
  const snapshot: LiveAuroraCatalogSnapshot = { tables, columns: [], indexes: [], tableSafety: [], uniqueData: [],
    measuredMinutesSafety: null, rcmRelations: tables.map((name) => ({ name, kind: 'r' })), rcmConstraints: [], rcmEnums: [], rcmData: [] };
  for (const table of baselineTables.filter((t) => seededTables.has(t[1]))) {
    for (const field of table[2].matchAll(/^    "(\w+)" (.*?)(?:,)?$/gm)) {
      const column = { table: table[1], name: field[1], object: `${table[1]}.${field[1]}`, columnSql: field[2] };
      // Arrays are covered by the original extension rather than these prerequisites.
      if (!field[2].startsWith('TEXT[]')) snapshot.columns.push(seedPrerequisiteColumnShape(column as SeedPrerequisite));
    }
    const primary = table[2].match(/CONSTRAINT "(\w+)" PRIMARY KEY \((.*?)\)/)!;
    const columns = [...primary[2].matchAll(/"(\w+)"/g)].map((m) => m[1]);
    snapshot.rcmConstraints!.push({ table_name: table[1], constraint_name: primary[1], constraint_type: 'p', columns,
      foreign_schema: null, foreign_table: null, foreign_columns: [], on_delete: ' ', on_update: ' ', validated: true,
      deferrable: false, definition: `PRIMARY KEY (${columns.join(',')})` });
    snapshot.indexes.push({ table_name: table[1], index_name: primary[1], is_unique: true, is_valid: true,
      is_immediate: true, canonical_semantics: true, nulls_not_distinct: false, key_columns: columns, predicate: null, expressions: null });
  }
  for (const c of RCM_SEED_GAP_CONTRACTS) {
    if (!snapshot.columns.some((r) => `${r.table_name}.${r.column_name}` === c.object)) snapshot.columns.push(rcmColumnShape(c));
  }
  for (const c of RCM_SEED_PREREQUISITES) {
    if (c.kind === 'enum') snapshot.rcmEnums!.push({ type_name: c.name, labels: c.enumLabels! });
    if (c.kind === 'index') snapshot.indexes.push({ table_name: c.table, index_name: c.name, is_unique: true, is_valid: true,
      is_immediate: true, canonical_semantics: true, nulls_not_distinct: false, key_columns: c.columns!, predicate: null, expressions: null });
    if (c.kind === 'foreign_key' || c.kind === 'check') {
      const action: Record<string, string> = { CASCADE: 'c', RESTRICT: 'r', 'SET NULL': 'n', 'NO ACTION': 'a' };
      snapshot.rcmConstraints!.push({ table_name: c.table, constraint_name: c.name, constraint_type: c.kind === 'check' ? 'c' : 'f',
        columns: c.columns ?? [], foreign_schema: c.referenceTable ? 'public' : null, foreign_table: c.referenceTable ?? null,
        foreign_columns: c.referenceColumn ? [c.referenceColumn] : [], on_delete: action[c.onDelete!] ?? ' ',
        on_update: action[c.onUpdate!] ?? ' ', validated: true, deferrable: false,
        definition: c.kind === 'check' ? `CHECK (${c.expression})` : c.sourceText! });
    }
  }
  return snapshot;
}

describe('full RCM seed physical schema verification coverage', () => {
  it('derives the live inventory and covers all 718 rows, tables and value/identity columns', () => {
    expect(manifest).toHaveLength(718);
    expect(seededTables.size).toBe(49);
    expect(seededColumns.size).toBe(707);
    const objects = [...LIVE_AURORA_COLUMN_OBJECTS, MEASURED_MINUTES_OBJECT,
      ...LIVE_AURORA_UNIQUE_INDEXES.map((c) => c.object), ...allContracts.map((c) => c.object)];
    expect(new Set(objects).size).toBe(objects.length);
    expect(LIVE_AURORA_OBJECT_COUNT).toBe(objects.length);
    for (const table of seededTables) expect(objects).toContain(`table:${table}`);
    for (const column of seededColumns) expect(objects).toContain(column);
    const classified = classifyLiveAuroraDrift(fixture(), '');
    expect(classified.objects.map((c) => c.object).sort()).toEqual(objects.sort());
  });

  it('covers every current Prisma FK and uniqueness requirement on seed-provided columns', () => {
    for (const model of prismaModels) {
      const table = model.dbName ?? model.name;
      if (!seededTables.has(table)) continue;
      const fieldName = (name: string) => {
        const field = model.fields.find((f) => f.name === name)!;
        return field.dbName ?? field.name;
      };
      for (const field of model.fields) {
        const from = field.relationFromFields?.map(fieldName) ?? [];
        if (from.length && from.every((c) => seededColumns.has(`${table}.${c}`))) {
          const target = prismaModels.find((m) => m.name === field.type)!;
          const targetColumns = field.relationToFields!.map((name) => target.fields.find((f) => f.name === name)!).map((f) => f.dbName ?? f.name);
          expect(allContracts.some((c) => c.kind === 'foreign_key' && c.table === table
            && c.columns?.join(',') === from.join(',') && c.referenceTable === (target.dbName ?? target.name)
            && c.referenceColumn === targetColumns.join(','))).toBe(true);
        }
      }
      const uniqueKeys = [...model.uniqueFields, ...model.fields.filter((f) => f.isUnique || f.isId).map((f) => [f.name])];
      for (const key of uniqueKeys.map((names) => names.map(fieldName))) {
        if (!key.every((c) => seededColumns.has(`${table}.${c}`))) continue;
        expect(allContracts.some((c) => c.table === table && c.unique && c.columns?.join(',') === key.join(','))).toBe(true);
      }
    }
  });

  it('covers committed PK/FK/unique constraints applicable to the seed, including non-Prisma CHECKs', () => {
    for (const table of baselineTables.filter((t) => seededTables.has(t[1]))) {
      const name = table[2].match(/CONSTRAINT "(\w+)" PRIMARY KEY/)![1];
      expect(allContracts.some((c) => c.object === `primary:${table[1]}.${name}`)).toBe(true);
    }
    for (const match of baseline.matchAll(/ALTER TABLE "(\w+)" ADD CONSTRAINT "(\w+)" FOREIGN KEY \("(\w+)"\)/g)) {
      if (seededColumns.has(`${match[1]}.${match[3]}`)) expect(allContracts.some((c) => c.object === `fk:${match[1]}.${match[2]}`)).toBe(true);
    }
    const checks = RCM_SEED_PREREQUISITES.filter((c) => c.kind === 'check');
    expect(checks).toHaveLength(5);
    expect(allContracts.some((c) => c.object === 'service_order.patient_notified_at')).toBe(true);
    expect(allContracts.some((c) => c.object === 'service_order.patient_decision')).toBe(true);
  });

  it('verifies every external prerequisite against its actual migration source', async () => {
    await expect(verifySeedPrerequisiteSources(resolve('.'))).resolves.toBeUndefined();
    expect(RCM_SEED_PREREQUISITES.every((c) => c.statements.length === 0 && c.justification.length > 0)).toBe(true);
  });

  it.each(RCM_SEED_GAP_CONTRACTS.map((c) => [c.object, c] as const))('cross-checks reported gap %s against exact migration and Prisma physical fields', (object, c) => {
    const source = readFileSync(resolve('prisma/migrations', c.sourceMigration, 'migration.sql'), 'utf8');
    if (c.sourceText) expect(canonicalRcmSql(source)).toContain(canonicalRcmSql(c.sourceText));
    else {
      const table = baselineTables.find((m) => m[1] === c.table)!;
      expect(table[2]).toContain(`"${c.name}" ${c.columnSql}`);
    }
    const model = prismaModels.find((m) => (m.dbName ?? m.name) === c.table)!;
    const field = model.fields.find((f) => (f.dbName ?? f.name) === c.name)!;
    expect(field).toBeDefined();
    expect(field.isRequired).toBe(rcmColumnShape(c).is_nullable === 'NO');
    expect(RCM_SCHEMA_CONTRACTS.filter((known) => known.object === object)).toHaveLength(1);
  });

  it('distinguishes client UUID generation from a safe database default', () => {
    expect(RCM_SEED_REPORTED_GAP_DEFINITIONS['authorization_request.e_tag']).toBe('UUID NOT NULL');
    expect(RCM_SEED_REPORTED_GAP_DEFINITIONS['scribe_session.session_type']).toBe('VARCHAR(20) NOT NULL');
    expect(RCM_SEED_REPORTED_GAP_DEFINITIONS['rule_layer_result.source_register']).toBe('VARCHAR(64) NOT NULL');
    expect(RCM_SEED_REPORTED_GAP_DEFINITIONS['rule_layer_result.rule_key']).toBe('VARCHAR(128) NOT NULL');
  });

  it.each(RCM_SEED_GAP_CONTRACTS.map((c) => [c.object, c] as const))('fails closed for unsafe missing/present shapes of %s', (object, c) => {
    const snapshot = fixture();
    snapshot.columns = snapshot.columns.filter((r) => `${r.table_name}.${r.column_name}` !== object);
    snapshot.tableSafety = [{ table_name: c.table, visibility_authoritative: true, row_count: 10n }];
    const expected = rcmColumnShape(c);
    const safeOnPopulated = expected.is_nullable === 'YES' || expected.column_default !== null;
    expect(classifyRcmSeedSchema(snapshot).find((r) => r.object === object)?.classification)
      .toBe(safeOnPopulated ? 'MISSING_SAFE_ADDITIVE' : 'UNSAFE_REQUIRES_DATA_ACTION');
    snapshot.tableSafety[0].row_count = 0n;
    snapshot.tableSafety[0].visibility_authoritative = false;
    if (!safeOnPopulated) expect(classifyRcmSeedSchema(snapshot).find((r) => r.object === object)?.classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
    snapshot.tableSafety[0].visibility_authoritative = true;
    expect(classifyRcmSeedSchema(snapshot).find((r) => r.object === object)?.classification).toBe('MISSING_SAFE_ADDITIVE');
    snapshot.columns.push({ ...expected, column_default: 'unexpected_default()' });
    expect(classifyRcmSeedSchema(snapshot).find((r) => r.object === object)?.classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
  });
});

describe('explicit verification-only core prerequisites', () => {
  const snapshot = fixture();
  const classified = new Map(classifySeedPrerequisites(snapshot).map((c) => [c.object, c]));
  it.each(RCM_SEED_PREREQUISITES.map((c) => [c.object, c] as const))('accepts exact catalog shape for %s', (object) => {
    expect(classified.get(object)?.classification).toBe('PRESENT_COMPLIANT');
    expect(classified.get(object)?.repairDdlHash).toBeNull();
  });
  it.each(RCM_SEED_PREREQUISITES.map((c) => [c.object, c] as const))('never invents repair for missing/unavailable %s', (object, c) => {
    const missing = { ...snapshot, columns: snapshot.columns.filter((r) => `${r.table_name}.${r.column_name}` !== object),
      rcmRelations: snapshot.rcmRelations!.filter((r) => c.kind !== 'table' || r.name !== c.table),
      indexes: snapshot.indexes.filter((r) => !(c.kind === 'index' && r.table_name === c.table && r.key_columns.join(',') === c.columns!.join(','))),
      rcmConstraints: snapshot.rcmConstraints!.filter((r) => r.constraint_name !== c.name || r.table_name !== c.table),
      rcmEnums: snapshot.rcmEnums!.filter((r) => r.type_name !== c.name) };
    expect(classifySeedPrerequisites(missing).find((r) => r.object === object)?.classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
  });
  it('rejects domain/type/namespace/nullability/default/precision/generation drift', () => {
    const c = RCM_SEED_PREREQUISITES.find((r) => r.object === 'visit.service_description')!;
    const exact = seedPrerequisiteColumnShape(c);
    for (const delta of [{ domain_name: 'hidden_domain' }, { udt_name: 'text' }, { udt_schema: 'other' },
      { is_nullable: 'YES' }, { column_default: null }, { character_maximum_length: 255 }, { is_identity: 'YES' }, { is_generated: 'ALWAYS' }]) {
      expect(seedPrerequisiteColumnMatches(c, { ...exact, ...delta })).toBe(false);
    }
  });
  it('requires immediate valid referenced keys and exact validated FK semantics', () => {
    for (const keyDelta of [{ is_immediate: false }, { is_valid: false }, { canonical_semantics: false }]) {
      const altered = { ...snapshot, indexes: snapshot.indexes.map((i) => i.table_name === 'tenant' ? { ...i, ...keyDelta } : i) };
      expect(classifySeedPrerequisites(altered).find((c) => c.object === 'fk:patient.patient_tenant_id_fkey')?.classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
    }
    const altered = { ...snapshot, rcmConstraints: snapshot.rcmConstraints!.map((c) => ({ ...c, validated: false })) };
    expect(classifySeedPrerequisites(altered).filter((c) => c.kind === 'foreign_key' || c.kind === 'check' || c.kind === 'primary_key')
      .every((c) => c.classification === 'UNSAFE_REQUIRES_DATA_ACTION')).toBe(true);
  });
  it('preserves CHECK precedence, operators and literal content while accepting PostgreSQL grouping/casts', () => {
    expect(seedCheckExpressionTree("CHECK (((release_state)::text <> 'Released'::text) OR ((auth_requirement)::text <> 'Required'::text))"))
      .toBe(seedCheckExpressionTree("release_state <> 'Released' OR auth_requirement <> 'Required'"));
    expect(seedCheckExpressionTree('a OR (b AND c)')).not.toBe(seedCheckExpressionTree('(a OR b) AND c'));
    expect(seedCheckExpressionTree("a = 'A B'")).not.toBe(seedCheckExpressionTree("a = 'AB'"));
    expect(seedCheckExpressionTree('a OR unsafe @> expression')).toBeNull();
  });
});
