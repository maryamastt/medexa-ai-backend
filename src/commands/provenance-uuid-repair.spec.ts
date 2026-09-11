import { Prisma } from '@prisma/client';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { RCM_SCHEMA_CONTRACTS, rcmColumnShape, classifyRcmSeedSchema } from './rcm-seed-schema';
import { PROVENANCE_UUID_MIGRATION, PROVENANCE_UUID_GUARD_DDL, PROVENANCE_UUID_LOCK_STATEMENTS,
  provenanceConversionSafe, verifyProvenanceUuidMigration } from './provenance-uuid-repair';
import { buildLiveAuroraRepairPlan, classifyLiveAuroraDrift, compileLiveAuroraRepairStatements, type LiveAuroraCatalogSnapshot } from './live-aurora-drift';
import { assertProvenanceConversionWasLocked, lockProvenanceBeforePreflight, executeLiveAuroraSchemaRepairs } from './remediate-live-demo';

const object = 'provenance.model_invocation_id';
function observedSnapshot(): LiveAuroraCatalogSnapshot {
  const tables = ['provenance', 'model_invocation_log'];
  return {
    tables, columns: RCM_SCHEMA_CONTRACTS.filter((c) => c.kind === 'column' && tables.includes(c.table))
      .map((c) => ({ ...rcmColumnShape(c), ...(c.object === object ? { udt_name: 'text' } : {}) })),
    indexes: [{ table_name: 'model_invocation_log', index_name: 'model_invocation_log_pkey', key_columns: ['id'],
      is_unique: true, is_valid: true, is_immediate: true, canonical_semantics: true, nulls_not_distinct: false, predicate: null, expressions: null }],
    tableSafety: tables.map((table_name) => ({ table_name, row_count: 42n, visibility_authoritative: true })),
    uniqueData: [], measuredMinutesSafety: null, canBypassRls: false,
    rcmRelations: tables.map((name) => ({ name, kind: 'r' })),
    rcmSecurity: tables.map((table_name) => ({ table_name, catalog_authoritative: true, can_manage: true, enabled: false,
      forced: false, policy_count: 0, policy_name: null, command: null, permissive: null, roles: [], using_expression: null, check_expression: null })),
    provenanceInvocationSafety: { visibility_authoritative: true, validation_supported: true,
      non_null_count: 0n, invalid_uuid_count: 0n, orphan_count: 0n, tenant_mismatch_count: 0n }, provenanceDependencies: [],
    rcmConstraints: [], rcmData: [],
  };
}
const conversion = (s = observedSnapshot()) => classifyRcmSeedSchema(s).find((r) => r.object === object)!;

describe('new reviewed provenance UUID migration, never executed by tests', () => {
  it('verifies exact new source and preserves nulls, rows, tenants and references without cleanup DML', async () => {
    await expect(verifyProvenanceUuidMigration(process.cwd())).resolves.toBeUndefined();
    const source = readFileSync(resolve('prisma/migrations', PROVENANCE_UUID_MIGRATION, 'migration.sql'), 'utf8');
    expect(source).toContain('ALTER TABLE public.provenance ALTER COLUMN model_invocation_id TYPE UUID USING model_invocation_id::uuid;');
    expect(source).not.toMatch(/\b(?:UPDATE|DELETE|NULLIF|TRUNCATE|DROP)\b/);
    expect(source).toContain("IF source_type = 'pg_catalog.uuid'::regtype THEN RETURN; END IF;");
    expect(source).toContain('rows_before IS DISTINCT FROM rows_after');
    expect(source).toContain('nonnull_before IS DISTINCT FROM nonnull_after');
    expect(source).toContain('refs_before IS DISTINCT FROM refs_after');
    expect(source).toContain('pg_catalog.pg_depend');
  });
  it('classifies the reported nullable TEXT with 0 non-null values without assuming an empty table', () => {
    const s = observedSnapshot();
    expect(provenanceConversionSafe(s)).toBe(true);
    expect(conversion(s)).toMatchObject({ classification: 'MISMATCHED_SAFE_REPAIR', sourceMigration: PROVENANCE_UUID_MIGRATION });
    expect(compileLiveAuroraRepairStatements([conversion(s)])).toEqual([...PROVENANCE_UUID_LOCK_STATEMENTS, PROVENANCE_UUID_GUARD_DDL]);
  });
  it('compiles transaction-neutral SQL with guarded conversion before its dependent index and FK', () => {
    const dependentObjects = new Set([object,
      'index:provenance.provenance_model_invocation_id_idx',
      'fk:provenance.provenance_model_invocation_id_fkey']);
    const plan = buildLiveAuroraRepairPlan(classifyLiveAuroraDrift(observedSnapshot(), 'unused in this provenance-only repair selection'));
    const repairs = plan.repairs.filter((repair) => dependentObjects.has(repair.object));
    expect(repairs.map((repair) => repair.object)).toEqual([...dependentObjects]);
    const statements = compileLiveAuroraRepairStatements(repairs);
    // Remove dollar-quoted procedural bodies before checking SQL statement
    // boundaries. PL/pgSQL's internal BEGIN/END is not transaction control.
    const topLevel = statements.flatMap((sql) => sql
      .replace(/\$([A-Za-z_]\w*)?\$[\s\S]*?\$\1\$/g, "'procedural body'")
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/--[^\n]*/g, '')
      .split(';').map((statement) => statement.trim()).filter(Boolean));
    expect(topLevel.some((statement) => /^(?:BEGIN|START\s+TRANSACTION|COMMIT|END|ROLLBACK)\b/i.test(statement))).toBe(false);
    const guard = statements.findIndex((sql) => sql.trimStart().startsWith('DO $provenance_uuid$'));
    expect(guard).toBeGreaterThan(0);
    expect(statements[guard]).toContain('\nBEGIN\n');
    expect(statements[guard]).toContain('ALTER TABLE public.provenance ALTER COLUMN model_invocation_id TYPE UUID');
    expect(statements.findIndex((sql) => sql.includes('CREATE INDEX "provenance_model_invocation_id_idx"'))).toBeGreaterThan(guard);
    expect(statements.findIndex((sql) => sql.includes('ADD CONSTRAINT "provenance_model_invocation_id_fkey"'))).toBeGreaterThan(guard);
    expect(statements.slice(0, PROVENANCE_UUID_LOCK_STATEMENTS.length)).toEqual(PROVENANCE_UUID_LOCK_STATEMENTS);
  });
  it('allows non-null valid existing UUID references, with no value-erasing transformation', () => {
    const s = observedSnapshot(); s.provenanceInvocationSafety!.non_null_count = 11n;
    expect(conversion(s).classification).toBe('MISMATCHED_SAFE_REPAIR');
  });
  it('treats already-canonical UUID as compliant with no conversion', () => {
    const s = observedSnapshot(); s.columns.find((c) => c.table_name === 'provenance' && c.column_name === 'model_invocation_id')!.udt_name = 'uuid';
    expect(conversion(s).classification).toBe('PRESENT_COMPLIANT');
  });
  it.each(['invalid', 'orphan', 'cross-tenant', 'unknown-count', 'unknown-deps', 'dependency', 'hidden', 'non-owner', 'validator',
    'default', 'not-null', 'domain', 'generated', 'identity', 'invalid-key', 'deferred-key', 'parent-shape'])('keeps %s unsafe', (failure) => {
    const s = observedSnapshot(); const column = s.columns.find((c) => c.table_name === 'provenance' && c.column_name === 'model_invocation_id')!;
    if (failure === 'invalid') s.provenanceInvocationSafety!.invalid_uuid_count = 1n;
    if (failure === 'cross-tenant') s.provenanceInvocationSafety!.tenant_mismatch_count = 1n;
    if (failure === 'orphan') s.provenanceInvocationSafety!.orphan_count = 1n;
    if (failure === 'unknown-count') s.provenanceInvocationSafety!.non_null_count = null;
    if (failure === 'unknown-deps') delete s.provenanceDependencies;
    if (failure === 'dependency') s.provenanceDependencies = ['pg_rewrite:123'];
    if (failure === 'hidden') s.tableSafety[0].visibility_authoritative = false;
    if (failure === 'non-owner') s.rcmSecurity![0].can_manage = false;
    if (failure === 'validator') s.provenanceInvocationSafety!.validation_supported = false;
    if (failure === 'default') column.column_default = "'old'::text";
    if (failure === 'not-null') column.is_nullable = 'NO';
    if (failure === 'domain') column.domain_name = 'custom_domain';
    if (failure === 'generated') column.is_generated = 'ALWAYS';
    if (failure === 'identity') column.is_identity = 'YES';
    if (failure === 'invalid-key') s.indexes[0].is_valid = false;
    if (failure === 'deferred-key') s.indexes[0].is_immediate = false;
    if (failure === 'parent-shape') s.columns.find((c) => c.table_name === 'model_invocation_log' && c.column_name === 'id')!.udt_name = 'text';
    expect(conversion(s).classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
  });
  it('permits the dependent index and FK only after the proven conversion', () => {
    const s = observedSnapshot();
    const result = classifyRcmSeedSchema(s);
    for (const name of ['index:provenance.provenance_model_invocation_id_idx', 'fk:provenance.provenance_model_invocation_id_fkey']) {
      expect(result.find((r) => r.object === name)?.classification).toBe('MISSING_SAFE_ADDITIVE');
    }
  });
  it('rejects a missing-column request that becomes a conversion after an unlocked snapshot', () => {
    expect(() => assertProvenanceConversionWasLocked([conversion()], [{ ...conversion(), classification: 'MISSING_SAFE_ADDITIVE' }])).toThrow('unlocked');
    expect(() => assertProvenanceConversionWasLocked([conversion()], [conversion()])).not.toThrow();
  });
  it('takes bounded DDL locks before initial transaction snapshot/preflight', async () => {
    const tx = { $executeRaw: jest.fn().mockResolvedValue(0) };
    await lockProvenanceBeforePreflight(tx as never, [conversion()]);
    expect(tx.$executeRaw.mock.calls.map(([q]: [Prisma.Sql]) => q.sql)).toEqual(PROVENANCE_UUID_LOCK_STATEMENTS);
    expect(PROVENANCE_UUID_GUARD_DDL.indexOf('Invalid provenance UUID')).toBeLessThan(PROVENANCE_UUID_GUARD_DDL.indexOf('ALTER TABLE public.provenance'));
    const runtime = readFileSync(resolve('src/commands/remediate-live-demo.ts'), 'utf8');
    expect(runtime.indexOf('await lockProvenanceBeforePreflight(tx, requestedRepairs)')).toBeLessThan(runtime.indexOf('const schemaAtApply ='));
  });
  it('validates entire allowlist before locks or writes and propagates lock/guard failure', async () => {
    const tx = { $executeRaw: jest.fn().mockResolvedValue(0) };
    await expect(lockProvenanceBeforePreflight(tx as never, [{ ...conversion(), repairDdlHash: 'changed' }])).rejects.toThrow();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    tx.$executeRaw.mockRejectedValue(new Error('lock timeout'));
    await expect(lockProvenanceBeforePreflight(tx as never, [conversion()])).rejects.toThrow('lock timeout');
    tx.$executeRaw.mockReset().mockImplementation(async (sql: Prisma.Sql) => { if (sql.sql === PROVENANCE_UUID_GUARD_DDL) throw new Error('invalid concurrent value'); return 0; });
    await expect(executeLiveAuroraSchemaRepairs(tx as never, [conversion()])).rejects.toThrow('invalid concurrent value');
  });
});
