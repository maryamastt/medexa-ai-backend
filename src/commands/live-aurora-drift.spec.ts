import { RCM_SEED_PREREQUISITES } from './rcm-seed-required-schema';
import {
  compileLiveAuroraRepairStatements,
  LIVE_AURORA_COLUMN_OBJECTS,
  LIVE_AURORA_OBJECT_COUNT,
  LIVE_AURORA_UNIQUE_INDEXES,
  MEASURED_MINUTES_OBJECT,
  KNOWN_BLOCKED_RULE_VERSION_OBJECT,
  buildLiveAuroraRepairPlan,
  classifyLiveAuroraDrift,
  extractMeasuredMinutesExpression,
  generatedExpressionMatches,
  indexSemanticsMatch,
  repairStatementsForDriftObject,
  verifyLiveAuroraAuthoritativeSources,
  type LiveAuroraCatalogSnapshot,
  type SemanticIndexRow,
} from './live-aurora-drift';
import { APPEAL_DRAFT_CONVERSION_DDL, repairDefinitionFor, type SchemaColumnRow } from './live-demo-schema';
import { RCM_SCHEMA_CONTRACTS, RCM_TABLES, rcmColumnShape, classifyRcmSeedSchema } from './rcm-seed-schema';
import { probeProvenanceInvocation, probeAppealDraftJson, readLiveAuroraCatalogSnapshot } from './audit-live-aurora-drift';
import { buildSeedManifest } from '../../scripts/seed-rcm-mock-data';

const canonicalExpression = `CASE
  WHEN started_at IS NULL OR ended_at IS NULL THEN NULL
  ELSE floor(EXTRACT(EPOCH FROM (ended_at - started_at)) / 60)::integer
END`;

function emptySnapshot(): LiveAuroraCatalogSnapshot {
  return {
    tables: [], columns: [], indexes: [], tableSafety: [], uniqueData: [],
    measuredMinutesSafety: null,
  };
}

function indexRow(
  table_name: string,
  index_name: string,
  key_columns: string[],
): SemanticIndexRow {
  return {
    table_name, index_name, key_columns,
    is_unique: true, is_valid: true, is_immediate: true, nulls_not_distinct: false,
    predicate: null, expressions: null,
  };
}

describe('live Aurora 48-object authoritative inventory', () => {
  it('contains exactly 45 columns, 2 semantic unique indexes and 1 generated column', () => {
    expect(LIVE_AURORA_COLUMN_OBJECTS).toHaveLength(45);
    expect(LIVE_AURORA_UNIQUE_INDEXES).toHaveLength(2);
    expect(LIVE_AURORA_OBJECT_COUNT).toBe(48 + RCM_SCHEMA_CONTRACTS.length + RCM_SEED_PREREQUISITES.length);
    expect(MEASURED_MINUTES_OBJECT).toBe('service_order.measured_minutes');
  });

  it('validates every object against schema.prisma and committed migrations', async () => {
    const result = await verifyLiveAuroraAuthoritativeSources();
    expect(result.objectCount).toBe(LIVE_AURORA_OBJECT_COUNT);
    expect(generatedExpressionMatches(result.canonicalMeasuredMinutesExpression, canonicalExpression)).toBe(true);
  });

  it('extracts the complete nested generated expression, not a substring', () => {
    const sql = `ALTER TABLE service_order
      ADD COLUMN IF NOT EXISTS measured_minutes integer GENERATED ALWAYS AS (
        ${canonicalExpression}
      ) STORED;`;
    expect(extractMeasuredMinutesExpression(sql)).toBe(canonicalExpression);
  });
});

function compliantRcmSnapshot(): LiveAuroraCatalogSnapshot {
  const snapshot = emptySnapshot();
  snapshot.tables = [...new Set(['note_section', ...RCM_SCHEMA_CONTRACTS.flatMap((c) => [c.table, c.referenceTable].filter((t): t is string => Boolean(t)))])];
  snapshot.canBypassRls = true;
  snapshot.tableSafety = snapshot.tables.map((table_name) => ({ table_name, row_count: 0n, visibility_authoritative: true }));
  snapshot.rcmEnums = [{ type_name: 'QueryStatus', labels: ['Open', 'Closed', 'Answered'] }];
  snapshot.rcmConstraints = [];
  snapshot.rcmData = RCM_SCHEMA_CONTRACTS.map((c) => ({ object: c.object, violation_count: 0n, visibility_authoritative: true }));
  snapshot.rcmSecurity = RCM_TABLES.map((table_name) => ({ table_name, catalog_authoritative: true, can_manage: true, enabled: true, forced: true, policy_count: 1,
    policy_name: 'tenant_isolation', command: '*', roles: ['public'], permissive: true,
    using_expression: "(tenant_id = (current_setting('app.tenant_id'::text))::uuid)", check_expression: null }));
  snapshot.rcmFunctions = [];
  snapshot.rcmTriggers = [];
  snapshot.columns.push({ table_name: 'appeal', column_name: 'appeal_draft', data_type: 'jsonb', udt_name: 'jsonb',
    udt_schema: 'pg_catalog', domain_name: null, is_nullable: 'YES', column_default: null, is_generated: 'NEVER' });
  for (const c of RCM_SCHEMA_CONTRACTS) {
    if (c.kind === 'column') snapshot.columns.push(rcmColumnShape(c));
    if (c.kind === 'foreign_key' || c.kind === 'primary_key' || c.kind === 'check') {
      const actions: Record<string, string> = { CASCADE: 'c', RESTRICT: 'r', 'SET NULL': 'n' };
      snapshot.rcmConstraints.push({ table_name: c.table, constraint_name: c.name,
        constraint_type: c.kind === 'foreign_key' ? 'f' : c.kind === 'primary_key' ? 'p' : 'c',
        columns: c.columns ?? [], foreign_table: c.referenceTable ?? null, foreign_schema: c.referenceTable ? 'public' : null,
        foreign_columns: c.referenceColumn ? [c.referenceColumn] : [], on_delete: actions[c.onDelete!] ?? ' ', on_update: actions[c.onUpdate!] ?? ' ',
        validated: true, deferrable: false, definition: c.kind !== 'check' ? '' : c.name.includes('answered')
          ? "CHECK ((((status)::text <> 'Answered'::text) OR ((response_note_id IS NOT NULL) AND (responded_at IS NOT NULL))))"
          : "CHECK ((((status)::text <> 'Closed'::text) OR (closed_at IS NOT NULL)))" });
    }
    if (c.kind === 'index' || c.kind === 'primary_key') snapshot.indexes.push({ ...indexRow(c.table, c.name, c.columns!),
      is_unique: c.unique!, canonical_semantics: true });
    if (c.kind === 'function') snapshot.rcmFunctions.push({ name: c.name, argument_count: 0, language: 'plpgsql',
      return_type: 'trigger', security_definer: false, configuration: null, body: c.expression! });
    if (c.kind === 'trigger') snapshot.rcmTriggers.push({ table_name: c.table, name: c.name, trigger_type: c.triggerType!, enabled: 'O',
      function_name: c.functionName!, function_schema: 'public', has_condition: false, argument_count: 0 });
  }
  for (const c of RCM_SCHEMA_CONTRACTS.filter((c) => c.kind === 'foreign_key')) {
    if (!snapshot.columns.some((r) => r.table_name === c.referenceTable && r.column_name === c.referenceColumn)) {
      snapshot.columns.push({ table_name: c.referenceTable!, column_name: c.referenceColumn!, data_type: 'uuid',
        udt_name: 'uuid', is_nullable: 'NO', column_default: null, is_generated: 'NEVER' });
    }
    if (!snapshot.indexes.some((i) => i.table_name === c.referenceTable && i.is_unique && i.key_columns.join(',') === c.referenceColumn)) {
      snapshot.indexes.push({ ...indexRow(c.referenceTable!, `${c.referenceTable}_pkey`, [c.referenceColumn!]), canonical_semantics: true });
    }
  }
  return snapshot;
}

describe('RCM extension authoritative schema contracts', () => {
  it('covers every seeded column in the eight new tables and the exact 718-row manifest', () => {
    const manifest = buildSeedManifest();
    expect(manifest).toHaveLength(718);
    expect(RCM_SCHEMA_CONTRACTS).toHaveLength(217 + 19);
    expect(LIVE_AURORA_OBJECT_COUNT).toBe(LIVE_AURORA_OBJECT_COUNT);
    const columns = new Set(RCM_SCHEMA_CONTRACTS.filter((c) => c.kind === 'column').map((c) => c.object));
    for (const row of manifest.filter((r) => RCM_TABLES.includes(r.table))) {
      for (const field of Object.keys(row.values)) expect(columns.has(`${row.table}.${field}`)).toBe(true);
    }
    for (const field of ['urgency_score', 'value_score', 'winnability_score', 'priority_score', 'regulatory_citation', 'submitted_at', 'outcome_at']) {
      expect(columns.has(`appeal.${field}`)).toBe(true);
    }
    for (const field of ['case_id', 'parent_note_id', 'note_kind', 'status', 'signed_at', 'content_hash']) {
      expect(columns.has(`consultation_note.${field}`)).toBe(true);
    }
  });
  it.each(RCM_SCHEMA_CONTRACTS.map((c) => [c.object]))('%s is explicitly PRESENT_COMPLIANT with exact catalog evidence', (object) => {
    expect(classifyRcmSeedSchema(compliantRcmSnapshot()).find((r) => r.object === object)?.classification).toBe('PRESENT_COMPLIANT');
  });

  it.each(RCM_SCHEMA_CONTRACTS.filter((c) => c.kind !== 'storage').map((c) => [c.object]))('%s has a safe missing path only with complete dependencies/probes', (object) => {
    const s = compliantRcmSnapshot(); const c = RCM_SCHEMA_CONTRACTS.find((c) => c.object === object)!;
    if (c.kind === 'table') s.tables = s.tables.filter((t) => t !== c.table);
    if (c.kind === 'column') s.columns = s.columns.filter((r) => `${r.table_name}.${r.column_name}` !== object);
    if (['foreign_key', 'primary_key', 'check'].includes(c.kind)) s.rcmConstraints = s.rcmConstraints!.filter((r) => r.constraint_name !== c.name);
    if (c.kind === 'index' || c.kind === 'primary_key') s.indexes = s.indexes.filter((i) => i.index_name !== c.name);
    if (c.kind === 'enum') s.rcmEnums = c.name === 'QueryStatus' ? [] : [{ type_name: 'QueryStatus', labels: ['Open', 'Closed'] }];
    if (c.kind === 'security') s.rcmSecurity = s.rcmSecurity!.map((r) => r.table_name === c.table ? { ...r, enabled: false, forced: false, policy_count: 0, policy_name: null, command: null, permissive: null, roles: [], using_expression: null, check_expression: null } : r);
    if (c.kind === 'function') s.rcmFunctions = s.rcmFunctions!.filter((f) => f.name !== c.name);
    if (c.kind === 'trigger') s.rcmTriggers = s.rcmTriggers!.filter((t) => t.name !== c.name);
    const result = classifyRcmSeedSchema(s).find((r) => r.object === object)!;
    expect(result.classification).toBe('MISSING_SAFE_ADDITIVE');
    expect(repairStatementsForDriftObject(result).length).toBeGreaterThan(0);
  });

  it.each(RCM_SCHEMA_CONTRACTS.filter((c) => c.kind === 'column').map((c) => [c.object]))('never auto-alters present %s', (object) => {
    for (const override of [{ udt_name: 'unknown' }, { column_default: 'unsafe()' }, { is_nullable: 'INVALID' }, { is_generated: 'ALWAYS' }]) {
      const s = compliantRcmSnapshot(); Object.assign(s.columns.find((r) => `${r.table_name}.${r.column_name}` === object)!, override);
      const result = classifyRcmSeedSchema(s).find((r) => r.object === object)!;
      expect(result.classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
      expect(() => repairStatementsForDriftObject(result)).toThrow();
    }
  });

  it.each(RCM_SCHEMA_CONTRACTS.filter((c) => c.kind === 'foreign_key' || c.unique || c.kind === 'check').map((c) => [c.object]))('fails closed for %s with violations or hidden rows', (object) => {
    for (const probe of [{ violation_count: 1n, visibility_authoritative: true }, { violation_count: 0n, visibility_authoritative: false }]) {
      const s = compliantRcmSnapshot(); const c = RCM_SCHEMA_CONTRACTS.find((c) => c.object === object)!;
      s.tableSafety = s.tableSafety.map((r) => ({ ...r, row_count: 10n }));
      s.rcmConstraints = s.rcmConstraints!.filter((r) => r.constraint_name !== c.name);
      s.indexes = s.indexes.filter((r) => r.index_name !== c.name);
      s.rcmData = s.rcmData!.map((r) => r.object === object ? { ...r, ...probe } : r);
      expect(classifyRcmSeedSchema(s).find((r) => r.object === object)?.classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
    }
  });

  it('does not normalize the denial TEXT or alternate legacy provenance definitions', () => {
    const s = compliantRcmSnapshot();
    s.columns.find((c) => c.table_name === 'denial_case' && c.column_name === 'appeal_draft')!.udt_name = 'jsonb';
    s.columns.find((c) => c.table_name === 'provenance' && c.column_name === 'model_invocation_id')!.udt_name = 'text';
    s.columns.find((c) => c.table_name === 'provenance' && c.column_name === 'rule_ids')!.is_nullable = 'NO';
    const results = classifyRcmSeedSchema(s);
    for (const name of ['denial_case.appeal_draft', 'provenance.model_invocation_id', 'provenance.rule_ids']) {
      expect(results.find((r) => r.object === name)?.classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
    }
  });

  it.each([
    ['jsonb', 0n, true, 'PRESENT_COMPLIANT'],
    ['missing', 0n, true, 'MISSING_SAFE_ADDITIVE'],
    ['text', 0n, true, 'MISMATCHED_SAFE_REPAIR'],
    ['text', 1n, true, 'UNSAFE_REQUIRES_DATA_ACTION'],
    ['text', 0n, false, 'UNSAFE_REQUIRES_DATA_ACTION'],
    ['text', null, true, 'UNSAFE_REQUIRES_DATA_ACTION'],
    ['text', -1n, true, 'UNSAFE_REQUIRES_DATA_ACTION'],
    ['json', 0n, true, 'UNSAFE_REQUIRES_DATA_ACTION'],
  ] as const)('aligns both appeal contracts for %s / invalid=%s / visible=%s', (type, count, visible, expected) => {
    const s = compliantRcmSnapshot();
    const draft = s.columns.find((c) => c.table_name === 'appeal' && c.column_name === 'appeal_draft')!;
    draft.udt_name = type;
    if (type === 'missing') s.columns = s.columns.filter((c) => c !== draft);
    s.appealDraftSafety = { visibility_authoritative: visible, validation_supported: true, invalid_json_count: count };
    const report = classifyLiveAuroraDrift(s, canonicalExpression);
    const pair = report.objects.filter((r) => ['appeal.appeal_draft', 'storage:appeal.appeal_draft'].includes(r.object));
    expect(pair.map((r) => r.classification)).toEqual([expected, expected]);
    if (expected === 'MISMATCHED_SAFE_REPAIR') expect(compileLiveAuroraRepairStatements(pair)).toEqual([APPEAL_DRAFT_CONVERSION_DDL]);
    if (expected === 'MISSING_SAFE_ADDITIVE') expect(compileLiveAuroraRepairStatements(pair)).toEqual(repairDefinitionFor('appeal.appeal_draft')!.statements);
    expect(report.objects.find((r) => r.object === 'denial_case.appeal_draft')?.classification).toBe('PRESENT_COMPLIANT');
  });

  it.each(['default', 'nullable', 'generated', 'namespace', 'domain', 'parent', 'view', 'table_visibility', 'unsupported', 'absent_probe'])('blocks appeal conversion with %s mismatch', (mismatch) => {
    const s = compliantRcmSnapshot();
    const draft = s.columns.find((c) => c.table_name === 'appeal' && c.column_name === 'appeal_draft')!;
    draft.udt_name = 'text';
    s.appealDraftSafety = { visibility_authoritative: true, validation_supported: true, invalid_json_count: 0n };
    if (mismatch === 'default') draft.column_default = "'{}'::text";
    if (mismatch === 'nullable') draft.is_nullable = 'NO';
    if (mismatch === 'generated') draft.is_generated = 'ALWAYS';
    if (mismatch === 'namespace') draft.udt_schema = 'public';
    if (mismatch === 'domain') draft.domain_name = 'custom_draft';
    if (mismatch === 'parent') s.tables = s.tables.filter((t) => t !== 'appeal');
    if (mismatch === 'view') s.rcmRelations = [{ name: 'appeal', kind: 'v' }];
    if (mismatch === 'table_visibility') s.tableSafety = [];
    if (mismatch === 'unsupported') s.appealDraftSafety.validation_supported = false;
    if (mismatch === 'absent_probe') delete s.appealDraftSafety;
    expect(classifyLiveAuroraDrift(s, canonicalExpression).objects.find((r) => r.object === 'appeal.appeal_draft')?.classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
  });

  it('never compiles the storage repair without its matching column supplier', () => {
    const s = compliantRcmSnapshot(); s.columns = s.columns.filter((c) => c.table_name !== 'appeal');
    const storage = classifyRcmSeedSchema(s).find((r) => r.kind === 'storage')!;
    expect(() => compileLiveAuroraRepairStatements([storage])).toThrow('matching appeal');
  });

  it('blocks missing NOT NULL/no-default columns on populated or non-authoritative tables', () => {
    const s = compliantRcmSnapshot(); s.columns = s.columns.filter((r) => !(r.table_name === 'ai_invocation' && r.column_name === 'task'));
    s.tableSafety = [{ table_name: 'ai_invocation', row_count: 5n, visibility_authoritative: true }];
    expect(classifyRcmSeedSchema(s).find((r) => r.object === 'ai_invocation.task')?.classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
    s.tableSafety[0] = { ...s.tableSafety[0], row_count: 0n, visibility_authoritative: false };
    expect(classifyRcmSeedSchema(s).find((r) => r.object === 'ai_invocation.task')?.classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
  });

  it('blocks missing parents with absent dependencies or no post-RLS visibility', () => {
    for (const table of RCM_TABLES) {
      const s = compliantRcmSnapshot(); s.tables = s.tables.filter((t) => t !== table && t !== 'tenant');
      expect(classifyRcmSeedSchema(s).find((r) => r.object === `table:${table}`)?.classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
      s.tables.push('tenant'); s.canBypassRls = false;
      expect(classifyRcmSeedSchema(s).find((r) => r.object === `table:${table}`)?.classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
    }
  });

  it('detects changed decimal precision, FK actions, index semantics, checks and immutability guards', () => {
    const s = compliantRcmSnapshot();
    s.columns.find((c) => c.table_name === 'appeal' && c.column_name === 'urgency_score')!.numeric_scale = 3;
    s.rcmConstraints!.find((c) => c.constraint_type === 'f')!.on_delete = 'a';
    s.indexes.find((c) => c.index_name === 'hical_report_tenant_id_report_ref_key')!.canonical_semantics = false;
    s.rcmConstraints!.find((c) => c.constraint_type === 'c')!.validated = false;
    s.rcmFunctions![0].body = 'BEGIN RETURN NEW; END;';
    s.rcmTriggers![1].enabled = 'D';
    expect(classifyRcmSeedSchema(s).filter((r) => r.classification === 'UNSAFE_REQUIRES_DATA_ACTION').length).toBeGreaterThanOrEqual(6);
  });
});

describe('RCM read-only catalog and safety probes', () => {
  function reader(snapshot: LiveAuroraCatalogSnapshot, failureText = '') {
    const queries: string[] = [];
    const client = { $queryRaw: jest.fn(async (query: { sql: string }) => {
      const sql = query.sql; queries.push(sql);
      if (failureText && sql.includes(failureText)) throw new Error('injected catalog/probe failure');
      if (sql.includes('FROM information_schema.tables')) return snapshot.tables.map((table_name) => ({ table_name }));
      if (sql.includes('c.relkind::text AS kind')) return snapshot.tables.map((name) => ({ name, kind: 'r' }));
      if (sql.includes('FROM information_schema.columns')) return snapshot.columns;
      if (sql.includes('FROM pg_attribute a')) return snapshot.columns.map(({ table_name, column_name }) => ({ table_name, column_name }));
      if (sql.includes('FROM pg_index pi')) return snapshot.indexes;
      if (sql.includes('AS visibility_authoritative')) return snapshot.tableSafety;
      if (sql.includes('AS row_count')) return [{ row_count: 10n }];
      if (sql.includes('AS can_bypass')) return [{ can_bypass: snapshot.canBypassRls }];
      if (sql.includes('FROM pg_type t')) return snapshot.rcmEnums;
      if (sql.includes('FROM pg_constraint c')) return snapshot.rcmConstraints;
      if (sql.includes('AS policy_count')) return snapshot.rcmSecurity;
      if (sql.includes('FROM pg_proc p')) return snapshot.rcmFunctions;
      if (sql.includes('FROM pg_trigger g')) return snapshot.rcmTriggers;
      if (sql.includes('AS supported')) return [{ supported: true }];
      if (sql.includes('AS dependency')) return [];
      if (sql.includes('AS non_null_count')) return [{ non_null_count: 0n, invalid_uuid_count: 0n }];
      if (sql.includes('AS orphan_count')) return [{ orphan_count: 0n }];
      if (sql.includes('AS invalid_json_count')) return [{ invalid_json_count: 0n }];
      if (sql.includes('AS violation_count')) return [{ violation_count: 0n }];
      throw new Error(`Unrecognized offline SQL: ${sql}`);
    }) };
    return { client, queries };
  }

  it('reads full metadata and completes every applicable FK/unique/CHECK probe using SELECT only', async () => {
    const fake = reader(compliantRcmSnapshot());
    const snapshot = await readLiveAuroraCatalogSnapshot(fake.client as never);
    expect(fake.queries.every((sql) => sql.trimStart().startsWith('SELECT'))).toBe(true);
    const indexSql = fake.queries.find((sql) => sql.includes('FROM pg_index pi'))!;
    expect(indexSql).toContain('pi.indimmediate AS is_immediate');
    expect(indexSql.split('GROUP BY')[1]).toContain('pi.indimmediate');
    const expected = RCM_SCHEMA_CONTRACTS.filter((c) => c.kind === 'foreign_key' || c.kind === 'check' || c.unique);
    expect(snapshot.rcmData!.map((p) => p.object).sort()).toEqual(expected.map((c) => c.object).sort());
    expect(snapshot.rcmData!.every((p) => p.visibility_authoritative && p.violation_count === 0n)).toBe(true);
  });

  it('includes the authoritative appeal input probe in the complete catalog preflight', async () => {
    const initial = compliantRcmSnapshot();
    initial.columns.find((c) => c.table_name === 'appeal' && c.column_name === 'appeal_draft')!.udt_name = 'text';
    const fake = reader(initial);
    const snapshot = await readLiveAuroraCatalogSnapshot(fake.client as never);
    expect(snapshot.appealDraftSafety).toEqual({ visibility_authoritative: true, validation_supported: true, invalid_json_count: 0n });
    expect(classifyLiveAuroraDrift(snapshot, canonicalExpression).objects.find((r) => r.object === 'appeal.appeal_draft')?.classification).toBe('MISMATCHED_SAFE_REPAIR');
    expect(fake.queries.every((sql) => sql.trimStart().startsWith('SELECT'))).toBe(true);
  });

  it('uses complete owner/catalog evidence for RLS without BYPASS and does not scan hidden tables after FORCE', async () => {
    const initial = compliantRcmSnapshot(); initial.canBypassRls = false;
    initial.tableSafety = initial.tableSafety.map((p) => RCM_TABLES.includes(p.table_name) ? { ...p, visibility_authoritative: false } : p);
    const fake = reader(initial);
    const snapshot = await readLiveAuroraCatalogSnapshot(fake.client as never);
    for (const table of RCM_TABLES) {
      expect(snapshot.tableSafety.find((p) => p.table_name === table)).toMatchObject({ row_count: -1n, visibility_authoritative: false });
      expect(fake.queries.some((q) => q.includes(`AS row_count FROM public."${table}"`))).toBe(false);
      expect(classifyRcmSeedSchema(snapshot).find((r) => r.object === `security:${table}.tenant_isolation`)?.classification).toBe('PRESENT_COMPLIANT');
    }
    expect(fake.queries.find((q) => q.includes('AS policy_count'))).toContain("pg_has_role(current_user, t.relowner, 'USAGE')");
    expect(fake.queries.find((q) => q.includes('AS policy_count'))).toContain('true AS catalog_authoritative');
    expect(snapshot.rcmData!.every((p) => p.object.startsWith('fk:consultation_note.'))).toBe(true);
    expect(snapshot.provenanceInvocationSafety?.non_null_count).toBeNull();
  });

  it('does not turn missing aggregate responses into empty-table evidence', async () => {
    const fake = reader(compliantRcmSnapshot());
    const original = fake.client.$queryRaw.getMockImplementation()!;
    fake.client.$queryRaw.mockImplementation(async (query) => query.sql.includes('AS row_count') ? [] : original(query));
    const snapshot = await readLiveAuroraCatalogSnapshot(fake.client as never);
    expect(snapshot.tableSafety.every((p) => p.row_count === -1n)).toBe(true);
  });

  it('does not probe hidden FK parents and leaves the missing FK unsafe', async () => {
    const initial = compliantRcmSnapshot();
    initial.tableSafety = initial.tableSafety.map((p) => p.table_name === 'model_invocation_log' ? { ...p, visibility_authoritative: false } : p);
    initial.rcmConstraints = initial.rcmConstraints!.filter((c) => c.constraint_name !== 'provenance_model_invocation_id_fkey');
    const fake = reader(initial); const snapshot = await readLiveAuroraCatalogSnapshot(fake.client as never);
    expect(snapshot.rcmData!.some((p) => p.object === 'fk:provenance.provenance_model_invocation_id_fkey')).toBe(false);
    expect(classifyRcmSeedSchema(snapshot).find((r) => r.object === 'fk:provenance.provenance_model_invocation_id_fkey')?.classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
  });

  it('propagates a failed probe instead of substituting zero or continuing to DDL', async () => {
    const fake = reader(compliantRcmSnapshot(), 'AS violation_count');
    await expect(readLiveAuroraCatalogSnapshot(fake.client as never)).rejects.toThrow('injected catalog/probe failure');
    expect(fake.queries.every((sql) => sql.trimStart().startsWith('SELECT'))).toBe(true);
  });
});

describe('live Aurora semantic classification', () => {
  it('accepts PostgreSQL deparse formatting but rejects any full-expression change', () => {
    const deparsed = `CASE WHEN ((started_at IS NULL) OR (ended_at IS NULL))
      THEN NULL::integer
      ELSE (floor((EXTRACT(epoch FROM (ended_at - started_at)) / (60)::numeric)))::integer END`;
    expect(generatedExpressionMatches(deparsed, canonicalExpression)).toBe(true);
    expect(generatedExpressionMatches(
      deparsed.replace('ended_at - started_at', 'started_at - ended_at'),
      canonicalExpression,
    )).toBe(false);
  });

  it('matches unique semantics independently of the physical object name', () => {
    const expected = LIVE_AURORA_UNIQUE_INDEXES[0];
    expect(indexSemanticsMatch(
      indexRow('rule', 'customer_chosen_name', ['tenant_id', 'code']),
      expected,
    )).toBe(true);
    expect(indexSemanticsMatch(
      indexRow('rule', expected.canonicalDatabaseName, ['code', 'tenant_id']),
      expected,
    )).toBe(false);
    expect(indexSemanticsMatch(
      {
        ...indexRow('rule', expected.canonicalDatabaseName, ['tenant_id', 'code']),
        nulls_not_distinct: true,
      },
      expected,
    )).toBe(false);
  });

  it('classifies a semantic index under another name without proposing a duplicate', () => {
    const snapshot = emptySnapshot();
    snapshot.indexes.push(
      indexRow('rule', 'rule_tenant_code_unique', ['tenant_id', 'code']),
      indexRow('rule_version', 'rule_version_pair_unique', ['rule_id', 'version']),
    );
    const report = classifyLiveAuroraDrift(snapshot, canonicalExpression);
    const indexes = report.objects.filter((object) => object.kind === 'unique_index');
    expect(indexes.map((object) => object.classification)).toEqual([
      'SEMANTICALLY_PRESENT_DIFFERENT_NAME',
      'SEMANTICALLY_PRESENT_DIFFERENT_NAME',
    ]);
  });

  it('requires authoritative duplicate proof before a missing unique index is safe', () => {
    const snapshot = emptySnapshot();
    snapshot.uniqueData = LIVE_AURORA_UNIQUE_INDEXES.map((index) => ({
      object: index.object, duplicate_group_count: 0n, visibility_authoritative: false,
    }));
    let report = classifyLiveAuroraDrift(snapshot, canonicalExpression);
    expect(report.objects.find((object) => object.object === LIVE_AURORA_UNIQUE_INDEXES[0].object)?.classification)
      .toBe('UNSAFE_REQUIRES_DATA_ACTION');

    snapshot.uniqueData = snapshot.uniqueData.map((probe) => ({
      ...probe, visibility_authoritative: true,
    }));
    report = classifyLiveAuroraDrift(snapshot, canonicalExpression);
    expect(report.objects.find((object) => object.object === LIVE_AURORA_UNIQUE_INDEXES[0].object)?.classification)
      .toBe('MISSING_SAFE_ADDITIVE');
  });

  it('rejects duplicate rule tenant/code keys', () => {
    const snapshot = emptySnapshot();
    snapshot.tables = ['rule'];
    snapshot.uniqueData = [{
      object: LIVE_AURORA_UNIQUE_INDEXES[0].object,
      duplicate_group_count: 1n,
      visibility_authoritative: true,
    }];
    const object = classifyLiveAuroraDrift(snapshot, canonicalExpression).objects
      .find((entry) => entry.object === LIVE_AURORA_UNIQUE_INDEXES[0].object);
    expect(object?.classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
  });

  it('keeps duplicate rule_version keys explicitly blocked', () => {
    const snapshot = emptySnapshot();
    snapshot.tables = ['rule_version'];
    snapshot.uniqueData = [{
      object: KNOWN_BLOCKED_RULE_VERSION_OBJECT,
      duplicate_group_count: 2n,
      visibility_authoritative: true,
    }];
    const report = classifyLiveAuroraDrift(snapshot, canonicalExpression);
    expect(buildLiveAuroraRepairPlan(report).blocked.map((entry) => entry.object))
      .toEqual([KNOWN_BLOCKED_RULE_VERSION_OBJECT]);
  });

  it('classifies the generated column only after full expression and safety probes', () => {
    const snapshot = emptySnapshot();
    snapshot.tables = ['service_order'];
    snapshot.columns = [{
      table_name: 'service_order', column_name: 'measured_minutes', data_type: 'integer',
      udt_name: 'int4', is_nullable: 'YES', column_default: null,
      is_generated: 'NEVER', generation_expression: null,
    }];
    snapshot.measuredMinutesSafety = {
      expected_value_mismatch_count: 0n,
      visibility_authoritative: true,
      unmanaged_dependencies: [],
    };
    let result = classifyLiveAuroraDrift(snapshot, canonicalExpression).objects
      .find((object) => object.object === MEASURED_MINUTES_OBJECT);
    expect(result?.classification).toBe('MISMATCHED_SAFE_REPAIR');

    for (const unknown of [null, undefined, -1n, false, '']) {
      snapshot.measuredMinutesSafety.expected_value_mismatch_count = unknown as never;
      result = classifyLiveAuroraDrift(snapshot, canonicalExpression).objects
        .find((object) => object.object === MEASURED_MINUTES_OBJECT);
      expect(result?.classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
    }

    snapshot.measuredMinutesSafety.expected_value_mismatch_count = 1n;
    result = classifyLiveAuroraDrift(snapshot, canonicalExpression).objects
      .find((object) => object.object === MEASURED_MINUTES_OBJECT);
    expect(result?.classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');

    snapshot.measuredMinutesSafety.expected_value_mismatch_count = 0n;
    snapshot.measuredMinutesSafety.unmanaged_dependencies = ['customer_view'];
    result = classifyLiveAuroraDrift(snapshot, canonicalExpression).objects
      .find((object) => object.object === MEASURED_MINUTES_OBJECT);
    expect(result?.classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
  });

  it('uses the exact committed generated expression for a safe replacement', () => {
    const snapshot = emptySnapshot();
    snapshot.tables = ['service_order'];
    snapshot.columns = [{
      table_name: 'service_order', column_name: 'measured_minutes', data_type: 'integer',
      udt_name: 'int4', is_nullable: 'YES', column_default: null,
      is_generated: 'NEVER', generation_expression: null,
    }];
    snapshot.measuredMinutesSafety = {
      expected_value_mismatch_count: 0n,
      visibility_authoritative: true,
      unmanaged_dependencies: [],
    };
    const object = classifyLiveAuroraDrift(snapshot, canonicalExpression).objects
      .find((entry) => entry.object === MEASURED_MINUTES_OBJECT)!;
    const ddl = repairStatementsForDriftObject(object).join('\n');
    expect(ddl).toContain('DROP COLUMN measured_minutes');
    expect(ddl).toContain('GENERATED ALWAYS AS');
    expect(ddl).toContain('floor(EXTRACT(EPOCH FROM (ended_at - started_at)) / 60)::integer');
    expect(ddl).toContain('STORED');
  });

  it('always classifies the complete extended inventory and never authorizes writes', () => {
    const snapshot = emptySnapshot();
    const report = classifyLiveAuroraDrift(snapshot, canonicalExpression);
    expect(report.classifiedObjectCount).toBe(LIVE_AURORA_OBJECT_COUNT);
    expect(report.allObjectsClassified).toBe(true);
    expect(report.writesAllowed).toBe(false);
  });

  it('recognizes a representative canonical column shape', () => {
    const object = 'rule.procedure_codes';
    const snapshot = emptySnapshot();
    snapshot.tables = ['rule'];
    const definition = repairDefinitionFor(object)!;
    const row: SchemaColumnRow = {
      table_name: 'rule', column_name: 'procedure_codes', data_type: 'ARRAY',
      udt_name: '_text', is_nullable: 'NO', column_default: "'{}'::text[]",
    };
    expect(definition.postcheck(row)).toBe(true);
    snapshot.columns = [row];
    const result = classifyLiveAuroraDrift(snapshot, canonicalExpression).objects
      .find((entry) => entry.object === object);
    expect(result?.classification).toBe('PRESENT_COMPLIANT');
  });

  it('classifies a missing allowlisted column as safe additive', () => {
    const snapshot = emptySnapshot();
    snapshot.tables = ['rule'];
    const result = classifyLiveAuroraDrift(snapshot, canonicalExpression).objects
      .find((entry) => entry.object === 'rule.procedure_codes');
    expect(result?.classification).toBe('MISSING_SAFE_ADDITIVE');
  });

  it('classifies the three newly authoritative columns with their exact safety rules', () => {
    const snapshot = emptySnapshot();
    snapshot.tables = ['audit_event', 'appeal'];
    snapshot.tableSafety = [{
      table_name: 'audit_event', row_count: 2n, visibility_authoritative: true,
    }];

    const objects = classifyLiveAuroraDrift(snapshot, canonicalExpression).objects;
    expect(objects.find((entry) => entry.object === 'audit_event.tenant_id')?.classification)
      .toBe('UNSAFE_REQUIRES_DATA_ACTION');
    expect(objects.find((entry) => entry.object === 'audit_event.sequence')?.classification)
      .toBe('MISSING_SAFE_ADDITIVE');
    expect(objects.find((entry) => entry.object === 'appeal.appeal_draft')?.classification)
      .toBe('MISSING_SAFE_ADDITIVE');
  });

  it('allows missing audit_event.tenant_id only when authoritative visibility proves the table empty', () => {
    const snapshot = emptySnapshot();
    snapshot.tables = ['audit_event'];
    snapshot.tableSafety = [{
      table_name: 'audit_event', row_count: 0n, visibility_authoritative: true,
    }];
    const object = classifyLiveAuroraDrift(snapshot, canonicalExpression).objects
      .find((entry) => entry.object === 'audit_event.tenant_id')!;

    expect(object.classification).toBe('MISSING_SAFE_ADDITIVE');
    expect(repairStatementsForDriftObject(object)).toEqual([
      'ALTER TABLE "audit_event" ADD COLUMN IF NOT EXISTS "tenant_id" UUID NOT NULL',
    ]);
  });

  it('uses the exact committed sequence and appeal column definitions', () => {
    const snapshot = emptySnapshot();
    snapshot.tables = ['audit_event', 'appeal'];
    const objects = classifyLiveAuroraDrift(snapshot, canonicalExpression).objects;
    const sequence = objects.find((entry) => entry.object === 'audit_event.sequence')!;
    const appealDraft = objects.find((entry) => entry.object === 'appeal.appeal_draft')!;

    expect(repairStatementsForDriftObject(sequence)).toEqual([
      'ALTER TABLE "audit_event" ADD COLUMN IF NOT EXISTS "sequence" INTEGER NOT NULL DEFAULT 0',
    ]);
    expect(repairStatementsForDriftObject(appealDraft)).toEqual([
      'ALTER TABLE "appeal" ADD COLUMN IF NOT EXISTS "appeal_draft" JSONB',
    ]);
  });
});

describe('read-only appeal JSONB input validation', () => {
  it.each([0n, 2n, null])('returns aggregate invalid_json_count=%s without reading PHI values', async (count) => {
    const query = jest.fn().mockResolvedValueOnce([{ supported: true }]).mockResolvedValueOnce(count === null ? [] : [{ invalid_json_count: count }]);
    const proof = await probeAppealDraftJson({ $queryRaw: query } as never, true, true);
    expect(proof).toEqual({ visibility_authoritative: true, validation_supported: true, invalid_json_count: count });
    const sql = query.mock.calls[1][0].sql;
    expect(sql).toContain("pg_catalog.pg_input_is_valid(appeal_draft, 'pg_catalog.jsonb') IS DISTINCT FROM TRUE");
    expect(sql).toContain('appeal_draft IS NOT NULL');
    expect(sql).toContain('count(*)::bigint AS invalid_json_count FROM public.appeal');
    expect(sql).not.toMatch(/tenant_id|::jsonb|UPDATE|ALTER|CREATE/);
  });
  it.each([[false, true], [true, false]])('does not scan non-TEXT or non-authoritative storage (%s/%s)', async (isText, visible) => {
    const query = jest.fn(); await probeAppealDraftJson({ $queryRaw: query } as never, isText, visible);
    expect(query).not.toHaveBeenCalled();
  });
  it.each([{ rows: [] }, { rows: [{ supported: false }] }])('fails closed when validator capability is unavailable', async ({ rows }) => {
    const query = jest.fn().mockResolvedValue(rows);
    expect(await probeAppealDraftJson({ $queryRaw: query } as never, true, true)).toEqual({ visibility_authoritative: true, validation_supported: false, invalid_json_count: null });
    expect(query).toHaveBeenCalledTimes(1);
  });
  it('propagates validator failure without catch-and-continue', async () => {
    const query = jest.fn().mockResolvedValueOnce([{ supported: true }]).mockRejectedValueOnce(new Error('validation failed'));
    await expect(probeAppealDraftJson({ $queryRaw: query } as never, true, true)).rejects.toThrow('validation failed');
  });
});

describe('provenance invocation physical contract and orphan safety', () => {
  const key = 'provenance.model_invocation_id';
  const fk = 'fk:provenance.provenance_model_invocation_id_fkey';
  const index = 'index:provenance.provenance_model_invocation_id_idx';
  const get = (s: LiveAuroraCatalogSnapshot, object: string) => classifyRcmSeedSchema(s).find((r) => r.object === object)!;

  it('accepts exact nullable UUID/no-default and adds a missing nullable UUID using baseline DDL', () => {
    const s = compliantRcmSnapshot(); expect(get(s, key).classification).toBe('PRESENT_COMPLIANT');
    s.columns = s.columns.filter((c) => `${c.table_name}.${c.column_name}` !== key);
    expect(get(s, key).classification).toBe('MISSING_SAFE_ADDITIVE');
    expect(repairStatementsForDriftObject(get(s, key))).toEqual(['ALTER TABLE "provenance" ADD COLUMN "model_invocation_id" UUID']);
  });

  it.each([0n, 1n, null])('keeps TEXT unsafe even with invalid_uuid_count=%s without complete conversion proofs', (count) => {
    const s = compliantRcmSnapshot(); s.columns.find((c) => `${c.table_name}.${c.column_name}` === key)!.udt_name = 'text';
    s.provenanceInvocationSafety = { visibility_authoritative: true, validation_supported: true, non_null_count: 1n, invalid_uuid_count: count, orphan_count: 0n };
    for (const object of [key, fk, index]) expect(get(s, object).classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
    expect(get(s, key).reason).toContain('Reviewed TEXT-to-UUID conversion requires');
    expect(() => repairStatementsForDriftObject({ ...get(s, key), classification: 'MISMATCHED_SAFE_REPAIR' })).toThrow();
  });

  it.each(['orphans', 'unknown', 'hidden-child', 'hidden-parent', 'invalid-key', 'deferred-key', 'unknown-key'])('blocks FK with %s despite otherwise canonical UUID storage', (failure) => {
    const s = compliantRcmSnapshot(); s.rcmConstraints = s.rcmConstraints!.filter((c) => c.constraint_name !== 'provenance_model_invocation_id_fkey');
    if (failure === 'orphans') s.rcmData = s.rcmData!.map((p) => p.object === fk ? { ...p, violation_count: 1n } : p);
    if (failure === 'unknown') s.rcmData = s.rcmData!.filter((p) => p.object !== fk);
    if (failure.startsWith('hidden-')) s.tableSafety = s.tableSafety.map((p) => p.table_name === (failure === 'hidden-child' ? 'provenance' : 'model_invocation_log') ? { ...p, visibility_authoritative: false } : p);
    if (failure === 'invalid-key') s.indexes.find((i) => i.table_name === 'model_invocation_log' && i.is_unique)!.is_valid = false;
    if (failure === 'deferred-key') s.indexes.find((i) => i.table_name === 'model_invocation_log' && i.is_unique)!.is_immediate = false;
    if (failure === 'unknown-key') delete s.indexes.find((i) => i.table_name === 'model_invocation_log' && i.is_unique)!.is_immediate;
    expect(get(s, fk).classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
  });

  it('orders missing canonical UUID before its index and zero-orphan-proven FK', () => {
    const s = compliantRcmSnapshot();
    s.columns = s.columns.filter((c) => `${c.table_name}.${c.column_name}` !== key);
    s.rcmConstraints = s.rcmConstraints!.filter((c) => c.constraint_name !== 'provenance_model_invocation_id_fkey');
    s.indexes = s.indexes.filter((i) => i.index_name !== 'provenance_model_invocation_id_idx');
    const plan = buildLiveAuroraRepairPlan(classifyLiveAuroraDrift(s, canonicalExpression));
    const objects = plan.repairs.filter((r) => [key, fk, index].includes(r.object)).map((r) => r.object);
    expect(objects).toEqual([key, index, fk]);
  });

  it('adds missing FK after authoritative zero-orphan proof on an existing UUID column', () => {
    const s = compliantRcmSnapshot(); s.rcmConstraints = s.rcmConstraints!.filter((c) => c.constraint_name !== 'provenance_model_invocation_id_fkey');
    expect(get(s, fk).classification).toBe('MISSING_SAFE_ADDITIVE');
    expect(repairStatementsForDriftObject(get(s, fk))).toEqual([RCM_SCHEMA_CONTRACTS.find((c) => c.object === fk)!.statements[0]]);
  });
});

describe('read-only provenance UUID diagnostics', () => {
  const columns = (type = 'text') => compliantRcmSnapshot().columns.filter((c) => ['provenance', 'model_invocation_log'].includes(c.table_name))
    .map((c) => c.table_name === 'provenance' && c.column_name === 'model_invocation_id' ? { ...c, udt_name: type } : c);
  it.each([0n, 3n])('counts invalid UUID text (%s) before attempting the guarded orphan diagnostic', async (count) => {
    const query = jest.fn().mockResolvedValueOnce([{ supported: true }])
      .mockResolvedValueOnce([{ non_null_count: 4n, invalid_uuid_count: count }]).mockResolvedValueOnce([{ orphan_count: 0n }]);
    const proof = await probeProvenanceInvocation({ $queryRaw: query } as never, columns(), true, true);
    expect(proof).toMatchObject({ non_null_count: 4n, invalid_uuid_count: count, orphan_count: count === 0n ? 0n : null });
    expect(query).toHaveBeenCalledTimes(count === 0n ? 3 : 2);
    expect(query.mock.calls[1][0].sql).toContain("pg_catalog.pg_input_is_valid(model_invocation_id, 'pg_catalog.uuid')");
    expect(query.mock.calls.every(([q]) => q.sql.trimStart().startsWith('SELECT'))).toBe(true);
    if (count === 0n) expect(query.mock.calls[2][0].sql).toContain('CASE WHEN pg_catalog.pg_input_is_valid');
  });
  it.each(['hidden', 'unsupported', 'empty-response', 'error'])('fails closed when diagnostic proof is %s', async (failure) => {
    const query = jest.fn().mockResolvedValueOnce(failure === 'unsupported' ? [{ supported: false }] : [{ supported: true }]).mockResolvedValueOnce([]);
    if (failure === 'error') query.mockReset().mockRejectedValue(new Error('probe failed'));
    const operation = probeProvenanceInvocation({ $queryRaw: query } as never, columns(), failure !== 'hidden', true);
    if (failure === 'error') await expect(operation).rejects.toThrow('probe failed');
    else expect((await operation)?.invalid_uuid_count).toBeNull();
    if (failure === 'hidden') expect(query).not.toHaveBeenCalled();
  });
  it('never compares against a hidden parent and preserves unknown orphan count', async () => {
    const query = jest.fn().mockResolvedValueOnce([{ non_null_count: 1n, invalid_uuid_count: 0n }]);
    const proof = await probeProvenanceInvocation({ $queryRaw: query } as never, columns('uuid'), true, false);
    expect(proof).toMatchObject({ visibility_authoritative: false, orphan_count: null });
    expect(query).toHaveBeenCalledTimes(1);
  });
});

describe('known rule-version blocker requires authoritative zero duplicate groups', () => {
  it.each([
    [0n, true, 'MISSING_SAFE_ADDITIVE'], [1n, true, 'UNSAFE_REQUIRES_DATA_ACTION'],
    [0n, false, 'UNSAFE_REQUIRES_DATA_ACTION'], [-1n, true, 'UNSAFE_REQUIRES_DATA_ACTION'],
    [null, true, 'UNSAFE_REQUIRES_DATA_ACTION'],
  ] as const)('classifies count=%s, authoritative=%s as %s', (count, visible, expected) => {
    const s = emptySnapshot(); s.tables = ['rule_version'];
    s.uniqueData = [{ object: KNOWN_BLOCKED_RULE_VERSION_OBJECT, duplicate_group_count: count as bigint, visibility_authoritative: visible }];
    const report = classifyLiveAuroraDrift(s, canonicalExpression);
    expect(report.objects.find((r) => r.object === KNOWN_BLOCKED_RULE_VERSION_OBJECT)?.classification).toBe(expected);
    const plan = buildLiveAuroraRepairPlan(report);
    expect(plan.blocked.map((r) => r.object)).toEqual(expected === 'MISSING_SAFE_ADDITIVE' ? [] : [KNOWN_BLOCKED_RULE_VERSION_OBJECT]);
    expect(plan.unexpectedUnsafe.some((r) => r.object === KNOWN_BLOCKED_RULE_VERSION_OBJECT)).toBe(false);
  });
});
