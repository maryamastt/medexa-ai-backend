import {
  buildSeedManifest,
  insertSeedRow,
  postgresSeedAdapter,
  runSeedWorkflow,
  SeedConflictError,
  TENANT_ID,
  withSeedTenantTransaction,
  withTransaction,
  type SqlClient,
} from './seed-rcm-mock-data';
import { RCM_TABLES } from './rcm-seed-schema';

// This suite isolates tenant behavior after a successful schema gate. The full
// authoritative schema gate is exercised separately by seed-schema-preflight.spec.ts.
jest.mock('./seed-schema-preflight', () => ({ inspectAuthoritativeSeedSchema: jest.fn(async () => []) }));

const otherTenant = '99999999-9999-4999-8999-999999999999';

// Isolated SQL-boundary policy double: validates transaction-local context and
// INSERT tenant predicates without a pg Pool, database, or migration execution.
// Full relational/scenario coverage remains in seed-rcm-mock-data.spec.ts.
function tenantPolicyClient(effectiveContext?: string | null) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  let tenant: string | null = null;
  let active = false;
  let rows: Array<{ table: string; tenant: unknown }> = [];
  let before: typeof rows = [];
  const client = { query: jest.fn(async (sql: string, params: unknown[] = []) => {
    queries.push({ sql, params });
    const result = (records: unknown[] = [], rowCount = records.length) => ({ rows: records, rowCount });
    if (sql === 'BEGIN') { active = true; before = [...rows]; return result(); }
    if (sql === 'COMMIT' || sql === 'ROLLBACK') {
      if (sql === 'ROLLBACK') rows = [...before];
      active = false; tenant = null;
      return result();
    }
    if (sql.startsWith('SET TRANSACTION')) return result();
    if (sql.includes("set_config('app.tenant_id'")) {
      if (!active || !sql.includes(', true)')) throw new Error('Tenant context must be transaction-local');
      tenant = String(params[0]);
      return result([{ set_config: tenant }]);
    }
    if (sql.includes("current_setting('app.tenant_id'")) {
      return result([{ tenant_id: effectiveContext === undefined ? tenant : effectiveContext }]);
    }
    if (sql.startsWith('INSERT INTO')) {
      const match = sql.match(/INSERT INTO "([a-z0-9_]+)" \((.*?)\) VALUES/)!;
      const columns = [...match[2].matchAll(/"([a-z0-9_]+)"/g)].map((column) => column[1]);
      const rowTenant = params[columns.indexOf('tenant_id')];
      if (!active || !tenant || tenant !== rowTenant) throw new Error('row-level security policy rejected insert');
      rows.push({ table: match[1], tenant: rowTenant });
      return result([], 1);
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  }) } as unknown as SqlClient;
  return { client, queries, rows: () => [...rows], tenant: () => tenant };
}

describe('RCM seed transaction tenant context after FORCE RLS (offline)', () => {
  const manifest = buildSeedManifest();

  it('uses the tenant-aware wrapper only for the production SQL adapter', () => {
    expect(postgresSeedAdapter.transaction).toBe(withSeedTenantTransaction);
    expect(manifest).toHaveLength(718);
  });

  it.each(RCM_TABLES)('sets and verifies local tenant context before inserting into %s', async (table) => {
    const db = tenantPolicyClient();
    const row = manifest.find((entry) => entry.table === table)!;
    await withSeedTenantTransaction(db.client, (tx) => insertSeedRow(tx, row));
    expect(db.rows()).toEqual([{ table, tenant: TENANT_ID }]);
    const sql = db.queries.map((query) => query.sql);
    expect(sql[0]).toBe('BEGIN');
    expect(sql[1]).toBe('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
    const configure = db.queries.findIndex((query) => query.sql.includes("set_config('app.tenant_id'"));
    const verify = sql.findIndex((query) => query.includes("current_setting('app.tenant_id'"));
    const insert = sql.findIndex((query) => query.startsWith('INSERT'));
    expect(configure).toBeGreaterThan(1);
    expect(verify).toBeGreaterThan(configure);
    expect(insert).toBeGreaterThan(verify);
    expect(db.queries[configure].params).toEqual([TENANT_ID]);
    expect(db.queries[configure].sql).toContain('$1, true)');
    expect(db.queries[configure].sql).not.toContain(TENANT_ID);
    expect(sql.at(-1)).toBe('COMMIT');
    expect(db.tenant()).toBeNull();
    expect(sql.join('\n')).not.toMatch(/\b(?:BYPASSRLS|DISABLE ROW LEVEL SECURITY|NO FORCE|UPDATE|DELETE|UPSERT)\b|row_security\s*=\s*off/i);
  });

  it.each(RCM_TABLES)('rejects a cross-tenant %s insert and rolls back earlier inserts', async (table) => {
    const db = tenantPolicyClient();
    const row = manifest.find((entry) => entry.table === table)!;
    await expect(withSeedTenantTransaction(db.client, async (tx) => {
      await insertSeedRow(tx, row);
      await insertSeedRow(tx, { ...row, values: { ...row.values, tenant_id: otherTenant } });
    })).rejects.toThrow('row-level security');
    expect(db.rows()).toEqual([]);
    expect(db.tenant()).toBeNull();
    expect(db.queries.at(-1)?.sql).toBe('ROLLBACK');
    expect(db.queries.some((query) => query.sql === 'COMMIT')).toBe(false);
  });

  it.each([null, otherTenant])('fails before INSERT when effective tenant context is %s', async (effective) => {
    const db = tenantPolicyClient(effective);
    const work = jest.fn(async () => undefined);
    await expect(withSeedTenantTransaction(db.client, work)).rejects.toThrow();
    expect(work).not.toHaveBeenCalled();
    expect(db.queries.at(-1)?.sql).toBe('ROLLBACK');
    expect(db.queries.some((query) => query.sql.startsWith('INSERT'))).toBe(false);
    expect(db.tenant()).toBeNull();
  });

  it('rejects tenant writes with no context and does not inherit context after commit', async () => {
    const db = tenantPolicyClient();
    const row = manifest.find((entry) => entry.table === 'provenance')!;
    await expect(withTransaction(db.client, (tx) => insertSeedRow(tx, row))).rejects.toThrow('row-level security');
    await withSeedTenantTransaction(db.client, (tx) => insertSeedRow(tx, row));
    await expect(withTransaction(db.client, (tx) => insertSeedRow(tx, row))).rejects.toThrow('row-level security');
    expect(db.rows()).toHaveLength(1);
    expect(db.tenant()).toBeNull();
  });

  it.each(['dry-run', 'apply'] as const)('keeps the full %s preflight fail-closed when FORCE hides global identities', async (mode) => {
    const queries: string[] = [];
    const client = { query: jest.fn(async (sql: string) => {
      queries.push(sql);
      if (sql.includes('SELECT table_name, column_name')) {
        const fields = new Map<string, { table_name: string; column_name: string; udt_name: string }>();
        for (const row of manifest) for (const column of new Set([...Object.keys(row.values), ...row.identities.flatMap(Object.keys)])) {
          const udt_name = column === 'appeal_draft' ? row.table === 'appeal' ? 'jsonb' : 'text'
            : column === 'rule_ids' ? '_text' : column === 'model_invocation_id' ? 'uuid' : 'text';
          fields.set(`${row.table}.${column}`, { table_name: row.table, column_name: column, udt_name });
        }
        fields.set('service_order.measured_minutes', { table_name: 'service_order', column_name: 'measured_minutes', udt_name: 'int4' });
        return { rows: [...fields.values()] };
      }
      if (sql.includes('SELECT data_type, udt_name')) return { rows: [{
        data_type: 'integer', udt_name: 'int4', is_nullable: 'YES', is_generated: 'ALWAYS',
        generation_expression: 'CASE WHEN started_at IS NULL OR ended_at IS NULL THEN NULL ELSE floor(EXTRACT(EPOCH FROM (ended_at - started_at)) / 60)::integer END',
      }] };
      if (sql.includes('AS visibility_authoritative')) {
        expect(sql).toContain("pg_has_role(current_user, c.relowner, 'USAGE')");
        return { rows: [...new Set(manifest.map((row) => row.table))].map((table_name) => ({
          table_name, visibility_authoritative: !RCM_TABLES.includes(table_name),
        })) };
      }
      throw new Error(`Hidden global identities must not be read or treated as missing: ${sql}`);
    }) } as unknown as SqlClient;
    await expect(runSeedWorkflow(mode, manifest, postgresSeedAdapter, client)).rejects.toMatchObject({
      name: SeedConflictError.name,
      conflicts: expect.arrayContaining(RCM_TABLES.map((table) => `visibility:${table}:not_authoritative`)),
    });
    expect(queries.every((sql) => sql.trimStart().startsWith('SELECT'))).toBe(true);
    expect(queries.some((sql) => sql.startsWith('SELECT to_jsonb(t)'))).toBe(false);
    expect(queries.some((sql) => /\b(?:INSERT|UPDATE|DELETE|BYPASSRLS)\b/.test(sql))).toBe(false);
  });
});
