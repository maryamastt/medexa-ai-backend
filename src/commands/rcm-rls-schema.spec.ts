import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readLiveAuroraCatalogSnapshot } from './audit-live-aurora-drift';
import { repairStatementsForDriftObject, type LiveAuroraCatalogSnapshot } from './live-aurora-drift';
import {
  classifyRcmSeedSchema,
  RCM_SCHEMA_CONTRACTS,
  RCM_TABLES,
  rcmColumnShape,
  type RcmSecurityRow,
} from './rcm-seed-schema';

const predicate = "(tenant_id = (current_setting('app.tenant_id'::text))::uuid)";

function securityRow(table_name: string, missing = false): RcmSecurityRow {
  return {
    table_name,
    enabled: !missing,
    forced: !missing,
    policy_count: missing ? 0 : 1,
    policy_name: missing ? null : 'tenant_isolation',
    command: missing ? null : '*',
    roles: missing ? [] : ['public'],
    permissive: missing ? null : true,
    using_expression: missing ? null : predicate,
    check_expression: null,
    catalog_authoritative: true,
    can_manage: true,
  };
}

function snapshotFor(table: string, missing = false): LiveAuroraCatalogSnapshot {
  const tenant = RCM_SCHEMA_CONTRACTS.find((contract) => contract.object === `${table}.tenant_id`)!;
  return {
    tables: [table],
    columns: [rcmColumnShape(tenant)],
    indexes: [],
    tableSafety: [],
    uniqueData: [],
    measuredMinutesSafety: null,
    canBypassRls: false,
    rcmRelations: [{ name: table, kind: 'r' }],
    rcmSecurity: [securityRow(table, missing)],
  };
}

function classified(snapshot: LiveAuroraCatalogSnapshot, table: string) {
  return classifyRcmSeedSchema(snapshot).find((result) => result.object === `security:${table}.tenant_isolation`)!;
}

describe('eight RCM tenant RLS catalog contracts', () => {
  // Observed 2026-09-10 catalog facts are a fixture, never live authorization.
  const observed = {
    effectiveRole: 'postgres', owner: 'postgres', superuser: false, bypass: false,
    effectiveOwner: true, canSelect: true, enabled: false, forced: false,
  };

  it('classifies the observed eight owner-managed, RLS-disabled, policy-free tables as additive', () => {
    const snapshot: LiveAuroraCatalogSnapshot = {
      ...snapshotFor(RCM_TABLES[0], true),
      tables: [...RCM_TABLES],
      columns: RCM_TABLES.map((table) => rcmColumnShape(RCM_SCHEMA_CONTRACTS.find((c) => c.object === `${table}.tenant_id`)!)),
      canBypassRls: observed.superuser || observed.bypass,
      rcmRelations: RCM_TABLES.map((name) => ({ name, kind: 'r' })),
      rcmSecurity: RCM_TABLES.map((table) => ({ ...securityRow(table, true),
        enabled: observed.enabled, forced: observed.forced, can_manage: observed.effectiveOwner })),
      // The diagnostic proves visibility, not the total number of table rows.
      tableSafety: RCM_TABLES.map((table_name) => ({ table_name, row_count: -1n,
        visibility_authoritative: observed.canSelect && !observed.enabled })),
    };
    expect(observed.effectiveRole).toBe(observed.owner);
    expect(snapshot.canBypassRls).toBe(false);
    const results = RCM_TABLES.map((table) => classified(snapshot, table));
    expect(results).toHaveLength(8);
    expect(results.every((result) => result.classification === 'MISSING_SAFE_ADDITIVE')).toBe(true);
    expect(results.flatMap(repairStatementsForDriftObject)).toHaveLength(24);
  });

  it('post-FORCE catalog verification never reports hidden business rows as authoritative zero', async () => {
    const tenantColumns = RCM_TABLES.map((table) => rcmColumnShape(RCM_SCHEMA_CONTRACTS.find((c) => c.object === `${table}.tenant_id`)!));
    const queries: string[] = [];
    const client = { $queryRaw: jest.fn(async (query: { sql: string }) => {
      const sql = query.sql;
      queries.push(sql);
      if (sql.includes('FROM information_schema.tables')) return RCM_TABLES.map((table_name) => ({ table_name }));
      if (sql.includes('AS name, c.relkind')) return RCM_TABLES.map((name) => ({ name, kind: 'r' }));
      if (sql.includes('FROM information_schema.columns')) return tenantColumns;
      if (sql.includes('FROM pg_index')) return [];
      if (sql.includes('AS visibility_authoritative')) {
        expect(sql).toContain("pg_has_role(current_user, c.relowner, 'USAGE')");
        expect(sql).toContain('NOT c.relforcerowsecurity');
        return RCM_TABLES.map((table_name) => ({ table_name, visibility_authoritative: false }));
      }
      if (sql.includes('AS can_bypass')) return [{ can_bypass: false }];
      if (sql.includes('FROM pg_attribute')) return tenantColumns;
      if (sql.includes('FROM pg_type') || sql.includes('FROM pg_constraint')
        || sql.includes('FROM pg_proc') || sql.includes('FROM pg_trigger')) return [];
      if (sql.includes('FROM pg_policy')) return RCM_TABLES.map((table) => securityRow(table));
      throw new Error(`Unexpected query (hidden business-row scans are forbidden): ${sql}`);
    }) };
    const snapshot = await readLiveAuroraCatalogSnapshot(client as never);
    expect(snapshot.tableSafety).toEqual(RCM_TABLES.map((table_name) => ({
      table_name, row_count: -1n, visibility_authoritative: false,
    })));
    expect(snapshot.rcmData).toEqual([]);
    expect(RCM_TABLES.map((table) => classified(snapshot, table).classification))
      .toEqual(Array(8).fill('PRESENT_COMPLIANT'));
    expect(queries.some((sql) => /AS (row_count|violation_count|duplicate_group_count)/.test(sql))).toBe(false);
    expect(queries.every((sql) => sql.trimStart().startsWith('SELECT'))).toBe(true);
  });

  it('keeps precisely the eight regulatory, AI, provenance and query tables in scope', () => {
    expect([...RCM_TABLES].sort()).toEqual([
      'agent_run', 'ai_invocation', 'complaint_case', 'documentation_query',
      'hical_report', 'model_invocation_log', 'provenance', 'recovery_case',
    ]);
  });

  describe.each(RCM_TABLES)('%s', (table) => {
    it('recognizes exact catalog policy semantics without row visibility, ownership or BYPASSRLS', () => {
      const snapshot = snapshotFor(table);
      snapshot.tableSafety = [{ table_name: table, row_count: -1n, visibility_authoritative: false }];
      snapshot.rcmSecurity![0].can_manage = false;
      expect(classified(snapshot, table).classification).toBe('PRESENT_COMPLIANT');
    });

    it('adds an absent policy using only its exact committed triplet with authoritative ownership', () => {
      const snapshot = snapshotFor(table, true);
      const result = classified(snapshot, table);
      expect(result.classification).toBe('MISSING_SAFE_ADDITIVE');
      const ddl = repairStatementsForDriftObject(result);
      expect(ddl).toEqual([
        `ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY`,
        `ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY`,
        `CREATE POLICY "tenant_isolation" ON "${table}" FOR ALL USING (tenant_id = current_setting('app.tenant_id')::uuid)`,
      ]);
      const migration = readFileSync(resolve(process.cwd(), 'prisma/migrations/20260826000000_enable_rls/migration.sql'), 'utf8');
      for (const statement of ddl) expect(migration).toContain(`${statement};`);
      expect(ddl.join('\n')).not.toMatch(/\b(?:DROP|REPLACE|DISABLE|NO FORCE)\b/);
    });

    it.each([false, true])('does not treat BYPASSRLS=%s as authority to install policy for a non-owner', (bypass) => {
      const snapshot = snapshotFor(table, true);
      snapshot.canBypassRls = bypass;
      snapshot.rcmSecurity![0].can_manage = false;
      expect(classified(snapshot, table).classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
    });

    it.each([false, undefined])('requires positive catalog authority for exact and missing policies (%s)', (authority) => {
      for (const missing of [false, true]) {
        const snapshot = snapshotFor(table, missing);
        snapshot.rcmSecurity![0].catalog_authoritative = authority;
        expect(classified(snapshot, table).classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
      }
    });

    it('fails closed when policy catalog evidence is absent or duplicated', () => {
      for (const rows of [undefined, [], [securityRow(table), securityRow(table)]]) {
        const snapshot = snapshotFor(table);
        snapshot.rcmSecurity = rows;
        expect(classified(snapshot, table).classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
      }
    });

    it.each<Partial<RcmSecurityRow>>([
      { enabled: false }, { forced: false }, { policy_name: 'other_policy' },
      { policy_count: 0 }, { policy_count: 2 }, { command: 'r' },
      { roles: ['service'] }, { roles: ['public', 'service'] }, { permissive: false },
      { using_expression: "(tenant_id = (current_setting('app.tenant_id'::text, true))::uuid)" },
      { check_expression: predicate },
    ])('does not replace an existing mismatched policy: %j', (override) => {
      const snapshot = snapshotFor(table);
      Object.assign(snapshot.rcmSecurity![0], override);
      const result = classified(snapshot, table);
      expect(result.classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
      expect(() => repairStatementsForDriftObject(result)).toThrow();
    });

    it.each<Partial<RcmSecurityRow>>([
      { policy_count: -1 }, { policy_count: Number.NaN }, { policy_count: 2 },
      { policy_name: 'tenant_isolation' }, { command: '*' }, { roles: ['public'] },
      { permissive: false }, { using_expression: predicate }, { check_expression: 'true' },
      { can_manage: undefined },
    ])('fails closed on incomplete or ambiguous missing-policy evidence: %j', (override) => {
      const snapshot = snapshotFor(table, true);
      Object.assign(snapshot.rcmSecurity![0], override);
      expect(classified(snapshot, table).classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
    });

    it('requires the canonical tenant key before installing policy', () => {
      for (const mismatch of [{ udt_name: 'text' }, { is_nullable: 'YES' }, { column_default: 'gen_random_uuid()' }]) {
        const snapshot = snapshotFor(table, true);
        Object.assign(snapshot.columns[0], mismatch);
        expect(classified(snapshot, table).classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
      }
    });

    it('does not turn absent-parent metadata into permission to create its schema', () => {
      const snapshot = snapshotFor(table, true);
      snapshot.tables = [];
      snapshot.columns = [];
      snapshot.rcmRelations = [];
      expect(classified(snapshot, table).classification).toBe('UNSAFE_REQUIRES_DATA_ACTION');
    });
  });
});
