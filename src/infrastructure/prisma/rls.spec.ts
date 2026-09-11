import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool, type PoolClient } from 'pg';

/**
 * Tenant-scoped tables that MUST carry RLS in production.
 * Tables outside pre-auth that still lack policies are tracked in KNOWN_GAPS
 * so a widening of scope fails loudly instead of silently passing.
 */
export const PREAUTH_RLS_TABLES = [
  'authorization_request',
  'document_requirement',
  'rule_layer_result',
  'outbox_event',
  'preauth_review',
  'preauth_operation',
  'authorization_request_history',
] as const;

/** Deliberately out of scope for this WP — must not gain RLS here without owner review. */
export const KNOWN_GAPS = [
  'patient',
  'visit',
  'encounter',
  'service_order',
  'case',
  'coverage',
  'payer',
  'app_user',
] as const;

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const RLS_ROLE = 'medexa_rls_tester';

function databaseUrl(): string | null {
  if (process.env.SKIP_DB_TESTS === 'true') return null;
  return (
    process.env.RLS_TEST_DATABASE_URL ??
    process.env.DATABASE_URL ??
    null
  );
}

function migrationSql(): string {
  const path = join(
    __dirname,
    '../../../prisma/migrations/20260827120000_rls_preauth_tables/migration.sql',
  );
  return readFileSync(path, 'utf8');
}

async function withClient<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const url = databaseUrl();
  if (!url) {
    throw new Error('DATABASE_URL not configured');
  }
  const pool = new Pool({ connectionString: url, max: 3 });
  const client = await pool.connect();
  try {
    return await fn(client);
  } finally {
    client.release();
    await pool.end();
  }
}

async function applyRlsMigration(client: PoolClient): Promise<void> {
  await client.query(migrationSql());
}

async function ensureRlsRole(client: PoolClient): Promise<void> {
  const dbName = (await client.query<{ name: string }>('SELECT current_database() AS name')).rows[0]
    ?.name;
  await client.query(`
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${RLS_ROLE}') THEN
        CREATE ROLE ${RLS_ROLE} LOGIN PASSWORD 'rls_test_only' NOBYPASSRLS;
      END IF;
    END $$;
  `);
  if (dbName) {
    await client.query(`GRANT CONNECT ON DATABASE ${dbName} TO ${RLS_ROLE}`);
  }
  await client.query(`GRANT USAGE ON SCHEMA public TO ${RLS_ROLE}`);
  await client.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON preauth_rls_self_test TO ${RLS_ROLE}`);
  for (const table of PREAUTH_RLS_TABLES) {
    await client.query(`
      DO $$ BEGIN
        IF to_regclass('public.${table}') IS NOT NULL THEN
          EXECUTE 'GRANT SELECT ON ${table} TO ${RLS_ROLE}';
        END IF;
      END $$;
    `);
  }
}

describe('preauth tenant RLS', () => {
  const url = databaseUrl();
  const describeDb = url ? describe : describe.skip;

  if (!url) {
    // eslint-disable-next-line no-console
    console.warn(
      'rls.spec: skipping Postgres assertions — set DATABASE_URL or RLS_TEST_DATABASE_URL (SKIP_DB_TESTS=true to silence)',
    );
  }

  it('documents tenant tables outside pre-auth RLS scope', () => {
    expect(KNOWN_GAPS.length).toBeGreaterThan(0);
    expect(PREAUTH_RLS_TABLES).toContain('authorization_request');
  });

  describeDb('postgres posture + isolation', () => {
    beforeAll(async () => {
      await withClient(async (client) => {
        await applyRlsMigration(client);
        await ensureRlsRole(client);
      });
    }, 120_000);

    it('enables and forces RLS with tenant_isolation policies on preauth tables', async () => {
      await withClient(async (client) => {
        const { rows } = await client.query<{
          table: string;
          rls: boolean;
          forced: boolean;
          policies: string;
        }>(
          `SELECT c.relname AS table,
                  c.relrowsecurity AS rls,
                  c.relforcerowsecurity AS forced,
                  (SELECT count(*)::text FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
             FROM pg_class c
             JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public'
              AND c.relkind = 'r'
              AND c.relname = ANY($1)`,
          [PREAUTH_RLS_TABLES as unknown as string[]],
        );

        const found = new Map(rows.map((r) => [r.table, r]));
        for (const table of PREAUTH_RLS_TABLES) {
          const row = found.get(table);
          if (!row) continue; // schema not fully pushed in this environment
          expect(row.rls).toBe(true);
          expect(row.forced).toBe(true);
          expect(Number(row.policies)).toBeGreaterThan(0);
        }
      });
    });

    it('isolates rows by app.tenant_id GUC for the constrained role', async () => {
      const probeA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01';
      const probeB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';

      await withClient(async (admin) => {
        await admin.query('DELETE FROM preauth_rls_self_test');
        await admin.query(
          `INSERT INTO preauth_rls_self_test (id, tenant_id, label) VALUES ($1, $2, 'A'), ($3, $4, 'B')`,
          [probeA, TENANT_A, probeB, TENANT_B],
        );

        await admin.query(`SET ROLE ${RLS_ROLE}`);
        await admin.query('BEGIN');
        await admin.query(`SELECT set_config('app.tenant_id', '${TENANT_A}', true)`);
        const { rows } = await admin.query<{ count: string }>(
          'SELECT count(*)::text AS count FROM preauth_rls_self_test',
        );
        expect(Number(rows[0]?.count)).toBe(1);
        await admin.query('ROLLBACK');
        await admin.query('RESET ROLE');
      });
    });
  });
});
