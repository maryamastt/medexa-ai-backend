/**
 * Existing Docker mode: RCM_DISPOSABLE_PG_INTEGRATION=1.
 * New native mode: RCM_NATIVE_PG_INTEGRATION=1 plus an absolute
 * RCM_NATIVE_PG_BIN_DIR containing PostgreSQL 17.x tools.
 * Both modes create isolated resources and never accept an existing DB URL.
 * These engine tests do not authorize the full seed's blocked global preflight.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { Client, type ClientConfig } from 'pg';
import { Prisma } from '@prisma/client';
import { compileLiveAuroraRepairStatements, type DriftObjectResult } from './live-aurora-drift';
import { ddlHash } from './live-demo-schema';
import { PROVENANCE_UUID_GUARD_DDL, PROVENANCE_UUID_MIGRATION } from './provenance-uuid-repair';
import { RCM_SCHEMA_CONTRACTS } from './rcm-seed-schema';
import { readLiveAuroraCatalogSnapshot } from './live-aurora-catalog';
import { executeLiveAuroraSchemaRepairs, lockProvenanceBeforePreflight } from './remediate-live-demo';
import { insertSeedRow, TENANT_ID, withSeedTenantTransaction, withTransaction, type SeedRow, type SqlClient } from './seed-rcm-mock-data';
import {
  createNativePostgresResource,
  postgresIntegrationMode,
  resolveNativePostgresBinaries,
  type NativePostgresResource,
} from './native-postgres-integration-harness';

const integrationMode = postgresIntegrationMode();
// Native prerequisite failure happens during suite loading. An explicitly
// requested run therefore exits non-zero with zero silently skipped bodies.
const nativeBinaries = integrationMode === 'native' ? resolveNativePostgresBinaries() : null;
const integration = integrationMode === 'disabled' ? describe.skip : describe;
const localDocker = process.platform === 'win32' ? 'npipe:////./pipe/docker_engine' : 'unix:///var/run/docker.sock';
const otherTenant = '99999999-9999-4999-8999-999999999999';
const modelId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const rowId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const extraId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const appRole = 'rcm_disposable_app';
const conversion: DriftObjectResult = {
  object: 'provenance.model_invocation_id', kind: 'column', classification: 'MISMATCHED_SAFE_REPAIR',
  sourceMigration: PROVENANCE_UUID_MIGRATION, repairDdlHash: ddlHash(PROVENANCE_UUID_GUARD_DDL),
  actualDatabaseName: 'model_invocation_id', reason: 'Isolated integration fixture; execution-time guard is tested against actual PostgreSQL',
};
const dependents: DriftObjectResult[] = ['index:provenance.provenance_model_invocation_id_idx',
  'fk:provenance.provenance_model_invocation_id_fkey'].map((object) => {
  const contract = RCM_SCHEMA_CONTRACTS.find((entry) => entry.object === object)!;
  return { object, kind: contract.kind, classification: 'MISSING_SAFE_ADDITIVE', sourceMigration: contract.sourceMigration,
    repairDdlHash: ddlHash(contract.statements.join(';\n')), actualDatabaseName: null, reason: 'Disposable fixture dependency' };
});

function docker(args: string[]): string {
  // Explicit local endpoint overrides inherited Docker contexts; no registry pull.
  const env = Object.fromEntries(['SystemRoot', 'PATH', 'Path', 'TEMP', 'TMP', 'HOME', 'USERPROFILE']
    .filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]!]));
  try { return execFileSync('docker', ['--host', localDocker, ...args], { encoding: 'utf8', timeout: 30_000, env, stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
  catch { throw new Error('Disposable LOCAL PostgreSQL Docker operation failed; no inherited database or alternate host will be used'); }
}

function prismaSql(client: Client, events: string[]) {
  return {
    $executeRaw: async (sql: Prisma.Sql) => { events.push(sql.text); return (await client.query(sql.text, sql.values)).rowCount; },
  };
}

integration('real PostgreSQL guarded provenance conversion and FORCE RLS', () => {
  let container: string | undefined;
  let admin: Client;
  let app: Client;
  let appConfig: ClientConfig;
  let nativeResource: NativePostgresResource | undefined;

  beforeAll(async () => {
    let config: ClientConfig;
    let password: string;
    if (integrationMode === 'native') {
      nativeResource = await createNativePostgresResource(nativeBinaries!);
      config = nativeResource.clientConfig;
      password = nativeResource.password;
      admin = new Client(config);
      await admin.connect();
    } else {
      docker(['image', 'inspect', 'postgres:17.7']);
      const suffix = randomBytes(8).toString('hex');
      password = randomBytes(24).toString('hex');
      const name = `medexa-rcm-disposable-${suffix}`;
      container = docker(['run', '--pull=never', '--rm', '--detach', '--name', name,
        '--label', `medexa.rcm.disposable=${suffix}`, '--publish', '127.0.0.1::5432',
        '--env', `POSTGRES_PASSWORD=${password}`, '--env', 'POSTGRES_DB=postgres', 'postgres:17.7']);
      if (!/^[0-9a-f]{64}$/.test(container)) throw new Error('Unexpected disposable container identifier');
      const binding = docker(['port', container, '5432/tcp']);
      if (!/^127\.0\.0\.1:\d+$/.test(binding)) throw new Error('Disposable PostgreSQL must bind only IPv4 loopback');
      config = { host: '127.0.0.1', port: Number(binding.split(':')[1]), database: 'postgres',
        user: 'postgres', password, ssl: false, connectionTimeoutMillis: 1000,
        application_name: 'medexa_rcm_disposable_integration', options: '-c statement_timeout=15000 -c search_path=public' };
      let ready = false;
      for (let attempt = 0; attempt < 50; attempt += 1) {
        admin = new Client(config);
        try { await admin.connect(); ready = true; break; }
        catch { await admin.end().catch(() => undefined); await new Promise((done) => setTimeout(done, 200)); }
      }
      if (!ready) throw new Error('New disposable PostgreSQL container did not become ready');
    }
    await admin.query(`CREATE ROLE ${appRole} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '${password}'`);
    appConfig = { ...config, user: appRole };
    app = new Client(appConfig);
    await app.connect();
    const role = await app.query('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user');
    expect(role.rows).toEqual([{ rolsuper: false, rolbypassrls: false }]);
  }, 60_000);

  afterAll(async () => {
    try { await Promise.allSettled([app?.end(), admin?.end()]); }
    finally {
      if (nativeResource) await nativeResource.cleanup();
      else if (container && /^[0-9a-f]{64}$/.test(container)) docker(['rm', '--force', container]);
    }
  });

  beforeEach(async () => {
    // Destructive setup is confined to the dedicated database created above,
    // never a supplied connection string, existing server or developer database.
    await admin.query(`DROP SCHEMA public CASCADE; CREATE SCHEMA public AUTHORIZATION ${appRole}`);
    await app.query(`CREATE TABLE public.model_invocation_log (id UUID PRIMARY KEY, tenant_id UUID NOT NULL);
      CREATE TABLE public.provenance (id UUID PRIMARY KEY, tenant_id UUID NOT NULL, model_invocation_id TEXT, marker TEXT NOT NULL)`);
    await app.query('INSERT INTO public.model_invocation_log (id, tenant_id) VALUES ($1, $2)', [modelId, TENANT_ID]);
  });

  async function convert(dependencies = false, later?: () => Promise<void>) {
    const events: string[] = [];
    const repairs = dependencies ? [conversion, ...dependents] : [conversion];
    await withTransaction(app as unknown as SqlClient, async () => {
      const tx = prismaSql(app, events);
      await lockProvenanceBeforePreflight(tx as never, repairs);
      events.push('FIRST_TRANSACTION_SNAPSHOT');
      const locks = await app.query(`SELECT txid_current_snapshot(),
        EXISTS (SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND relation='public.provenance'::regclass AND mode='AccessExclusiveLock' AND granted) AS child_locked,
        EXISTS (SELECT 1 FROM pg_locks WHERE pid=pg_backend_pid() AND relation='public.model_invocation_log'::regclass AND mode='ShareLock' AND granted) AS parent_locked`);
      expect(locks.rows[0]).toMatchObject({ child_locked: true, parent_locked: true });
      await executeLiveAuroraSchemaRepairs(tx as never, repairs);
      await later?.();
    });
    expect(events.findIndex((sql) => sql.startsWith('LOCK TABLE public.provenance')))
      .toBeLessThan(events.indexOf('FIRST_TRANSACTION_SNAPSHOT'));
    return events;
  }

  async function type() {
    return (await app.query("SELECT udt_name FROM information_schema.columns WHERE table_schema='public' AND table_name='provenance' AND column_name='model_invocation_id'")).rows[0].udt_name;
  }

  it('runs actual compiled statements, preserves valid references/nulls/rows, and adds dependent keys after conversion', async () => {
    await app.query('INSERT INTO public.provenance VALUES ($1,$2,$3,$4),($5,$2,NULL,$6)', [rowId, TENANT_ID, modelId.toUpperCase(), 'reference', extraId, 'null']);
    const events = await convert(true);
    expect(await type()).toBe('uuid');
    expect((await app.query('SELECT id, tenant_id, model_invocation_id, marker FROM public.provenance ORDER BY id')).rows).toEqual([
      { id: rowId, tenant_id: TENANT_ID, model_invocation_id: modelId, marker: 'reference' },
      { id: extraId, tenant_id: TENANT_ID, model_invocation_id: null, marker: 'null' },
    ]);
    const actualCompiled = compileLiveAuroraRepairStatements([conversion, ...dependents]);
    expect(events.slice(events.indexOf("SET LOCAL search_path = public") + 1)).toEqual(actualCompiled);
    expect(events.findIndex((sql) => sql.includes('CREATE INDEX "provenance_model_invocation_id_idx"')))
      .toBeGreaterThan(events.indexOf(PROVENANCE_UUID_GUARD_DDL));
    expect(events.findIndex((sql) => sql.includes('ADD CONSTRAINT "provenance_model_invocation_id_fkey"')))
      .toBeGreaterThan(events.indexOf(PROVENANCE_UUID_GUARD_DDL));
    await convert(); // Already-UUID guard is a no-op even when dependent keys now exist.
    expect((await app.query('SELECT count(*)::int AS count FROM public.provenance')).rows[0].count).toBe(2);
  });

  it.each(['invalid', 'orphan', 'cross-tenant', 'dependency'] as const)('rejects %s and leaves original TEXT rows unchanged', async (failure) => {
    const reference = failure === 'invalid' ? 'not-a-uuid' : failure === 'orphan' ? extraId : modelId;
    await app.query('INSERT INTO public.provenance VALUES ($1,$2,$3,$4)', [rowId, failure === 'cross-tenant' ? otherTenant : TENANT_ID, reference, failure]);
    if (failure === 'dependency') await app.query('CREATE INDEX unmanaged_provenance_reference ON public.provenance(model_invocation_id)');
    await expect(convert()).rejects.toThrow(failure === 'dependency' ? 'dependencies require review'
      : failure === 'invalid' ? 'Invalid provenance UUID' : failure === 'orphan' ? 'Orphan provenance UUID' : 'Cross-tenant provenance UUID');
    expect(await type()).toBe('text');
    expect((await app.query('SELECT model_invocation_id, marker FROM public.provenance')).rows).toEqual([{ model_invocation_id: reference, marker: failure }]);
  });

  it('rolls back conversion, dependent DDL, and business DML when a later statement fails', async () => {
    await app.query('INSERT INTO public.provenance VALUES ($1,$2,$3,$4)', [rowId, TENANT_ID, modelId, 'original']);
    await expect(convert(true, async () => {
      await app.query('INSERT INTO public.provenance VALUES ($1,$2,NULL,$3)', [extraId, TENANT_ID, 'rollback']);
      await app.query('SELECT 1 / 0');
    })).rejects.toThrow('division by zero');
    expect(await type()).toBe('text');
    expect((await app.query('SELECT marker FROM public.provenance')).rows).toEqual([{ marker: 'original' }]);
    expect((await app.query("SELECT to_regclass('public.provenance_model_invocation_id_idx') AS index")).rows[0].index).toBeNull();
    expect((await app.query("SELECT count(*)::int AS count FROM pg_constraint WHERE conname='provenance_model_invocation_id_fkey'")).rows[0].count).toBe(0);
  });

  async function forceRls() {
    await convert();
    const security = RCM_SCHEMA_CONTRACTS.find((entry) => entry.object === 'security:provenance.tenant_isolation')!;
    for (const statement of security.statements) await app.query(statement);
    const visibility = await app.query(`SELECT r.rolsuper, r.rolbypassrls, t.relrowsecurity, t.relforcerowsecurity,
      (r.rolsuper OR r.rolbypassrls OR NOT t.relrowsecurity OR (pg_has_role(current_user,t.relowner,'USAGE') AND NOT t.relforcerowsecurity)) AS global_visibility
      FROM pg_class t JOIN pg_roles r ON r.rolname=current_user WHERE t.oid='public.provenance'::regclass`);
    expect(visibility.rows[0]).toEqual({ rolsuper: false, rolbypassrls: false, relrowsecurity: true, relforcerowsecurity: true, global_visibility: false });
  }

  function row(id = rowId, tenant = TENANT_ID): SeedRow {
    return { key: `provenance:${id}`, table: 'provenance', scenario: 'ISOLATED_ENGINE_TEST',
      values: { id, tenant_id: tenant, model_invocation_id: null, marker: 'synthetic' }, identities: [{ id }] };
  }

  async function insertIfTenantMissing(candidate: SeedRow): Promise<number> {
    // This is an engine-level tenant-scoped test, not a substitute production
    // preflight. The actual seeder still requires authoritative global proof.
    return withSeedTenantTransaction(app as unknown as SqlClient, async (client) => {
      const existing = await app.query('SELECT id FROM public.provenance WHERE tenant_id=$1 AND id=$2', [TENANT_ID, candidate.values.id]);
      if (existing.rowCount) return 0;
      await insertSeedRow(client, candidate);
      return 1;
    });
  }

  it('enforces same-tenant inserts and a zero-insert rerun for the non-bypass owner under FORCE', async () => {
    await forceRls();
    expect(await insertIfTenantMissing(row())).toBe(1);
    expect(await insertIfTenantMissing(row())).toBe(0);
    await expect(withSeedTenantTransaction(app as unknown as SqlClient, (client) => insertSeedRow(client, row(extraId, otherTenant))))
      .rejects.toThrow('row-level security');
    expect((await admin.query('SELECT count(*)::int AS count FROM public.provenance')).rows[0].count).toBe(1);
  });

  it('keeps shared authoritative catalog counts unknown after FORCE instead of accepting hidden zero', async () => {
    await app.query('INSERT INTO public.provenance VALUES ($1,$2,NULL,$3)', [rowId, otherTenant, 'hidden']);
    await forceRls();
    const queries: string[] = [];
    const snapshot = await readLiveAuroraCatalogSnapshot({ $queryRaw: async (query: Prisma.Sql) => {
      queries.push(query.text);
      return (await app.query(query.text, query.values)).rows;
    } } as never);
    expect(snapshot.tableSafety.find((table) => table.table_name === 'provenance'))
      .toEqual({ table_name: 'provenance', row_count: -1n, visibility_authoritative: false });
    expect(snapshot.provenanceInvocationSafety?.visibility_authoritative).toBe(false);
    expect(queries.some((query) => /SELECT count\(\*\)::bigint AS row_count FROM public\."provenance"/.test(query))).toBe(false);
  });

  it('hides another tenant identity but the immediate global PK rejects collision and rolls back the whole transaction', async () => {
    await app.query('INSERT INTO public.provenance VALUES ($1,$2,NULL,$3)', [rowId, otherTenant, 'other tenant']);
    await forceRls();
    await expect(withSeedTenantTransaction(app as unknown as SqlClient, async (client) => {
      expect((await app.query('SELECT id FROM public.provenance WHERE tenant_id=$1 AND id=$2', [TENANT_ID, rowId])).rowCount).toBe(0);
      await insertSeedRow(client, row(extraId));
      await insertSeedRow(client, row());
    })).rejects.toMatchObject({ code: '23505' });
    expect((await admin.query('SELECT id,tenant_id,marker FROM public.provenance')).rows).toEqual([{ id: rowId, tenant_id: otherTenant, marker: 'other tenant' }]);
  });

  it('keeps tenant-scoped dry-run reads read-only and does not equate hidden count zero with global absence', async () => {
    await app.query('INSERT INTO public.provenance VALUES ($1,$2,NULL,$3)', [rowId, otherTenant, 'hidden']);
    await forceRls();
    await app.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    try {
      await app.query("SELECT set_config('app.tenant_id',$1,true)", [TENANT_ID]);
      const settings = await app.query("SELECT current_setting('transaction_read_only') AS read_only, current_setting('app.tenant_id') AS tenant");
      expect(settings.rows[0]).toEqual({ read_only: 'on', tenant: TENANT_ID });
      expect((await app.query('SELECT count(*)::int AS count FROM public.provenance WHERE tenant_id=$1', [TENANT_ID])).rows[0].count).toBe(0);
      await expect(insertSeedRow(app as unknown as SqlClient, row(extraId))).rejects.toMatchObject({ code: '25006' });
    } finally { await app.query('ROLLBACK'); }
    expect((await admin.query('SELECT count(*)::int AS count FROM public.provenance')).rows[0].count).toBe(1);
  });
});
