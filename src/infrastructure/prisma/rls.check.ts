import { Pool } from 'pg';
// Loaded explicitly: this is a standalone script, not a Nest bootstrap, so
// nothing else has read `.env` by the time `DATABASE_URL` is needed.
import 'dotenv/config';

/**
 * Read-only RLS posture check against a *live* database (Supabase today).
 *
 * ── Why this exists separately from `rls.spec.ts` ──────────────────────────
 * `rls.spec.ts` proves that the policies *work*: it stands up a throwaway
 * Postgres, applies the real migrations, creates a `NOBYPASSRLS` login role and
 * then tries to read and write across the tenant boundary. It cannot be pointed
 * at a live database — it runs `CREATE ROLE`, applies migrations and inserts
 * fixtures under two hard-coded tenant ids. Against Supabase that is a
 * destructive operation on real data, so it is not offered here.
 *
 * This file answers the *other* half of the question, and answers it safely:
 * is row-level security actually turned on, forced, and policied on the
 * deployed database, and is the role the application connects as subject to it?
 * A migration that was never applied, a `prisma db push` that skipped the policy
 * SQL, or an app connecting as the table owner all produce a database that looks
 * correct and enforces nothing — and none of those are visible from the code.
 *
 * Every statement below is a catalogue `SELECT`. Nothing is written, nothing is
 * created, no tenant data is read. Safe to run against production.
 *
 *   npm run check:rls
 */

/** Tenant-scoped tables owned by pre-auth and its immediate dependencies. */
const PREAUTH_TABLES = [
  'authorization_request',
  'document_requirement',
  'rule_layer_result',
  'outbox_event',
  'preauth_review',
  'preauth_operation',
  'authorization_request_history',
];

type TablePosture = {
  table: string;
  exists: boolean;
  rowSecurityEnabled: boolean;
  rowSecurityForced: boolean;
  policyCount: number;
};

async function posture(pool: Pool, tables: string[]): Promise<TablePosture[]> {
  const { rows } = await pool.query<{
    table: string;
    rls: boolean;
    forced: boolean;
    policies: string;
  }>(
    `SELECT c.relname            AS table,
            c.relrowsecurity     AS rls,
            c.relforcerowsecurity AS forced,
            (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = ANY($1)`,
    [tables],
  );

  const found = new Map(rows.map((r) => [r.table, r]));
  return tables.map((table) => {
    const r = found.get(table);
    return {
      table,
      exists: Boolean(r),
      rowSecurityEnabled: r?.rls ?? false,
      // FORCE matters on its own: without it the table owner bypasses every
      // policy, so an app that happens to connect as the owner is unprotected
      // while `relrowsecurity` still reads true.
      rowSecurityForced: r?.forced ?? false,
      policyCount: r ? Number(r.policies) : 0,
    };
  });
}

async function connectedRole(pool: Pool) {
  const { rows } = await pool.query<{
    role: string;
    superuser: boolean;
    bypassrls: boolean;
  }>(
    `SELECT current_user AS role, rolsuper AS superuser, rolbypassrls AS bypassrls
       FROM pg_roles WHERE rolname = current_user`,
  );
  return rows[0];
}

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set — nothing to check.');
    process.exit(2);
  }

  const pool = new Pool({ connectionString: url, max: 2 });
  const problems: string[] = [];

  try {
    let role: Awaited<ReturnType<typeof connectedRole>>;
    try {
      role = await connectedRole(pool);
    } catch (err) {
      // Reported as "not verified", never as "verified" — an unreachable database
      // is the one outcome that must not be mistaken for a clean posture. A DNS
      // failure here usually means the URL is a retired Supabase direct-connection
      // host (`db.<ref>.supabase.co`) rather than the pooler
      // (`aws-<n>-<region>.pooler.supabase.com`), or the project is paused.
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`Could not reach the database: ${msg}`);
      console.error('RLS posture NOT VERIFIED — this is a gap, not a pass.');
      process.exitCode = 2;
      return;
    }

    console.log(`Connected as: ${role.role}`);
    console.log(`  superuser=${role.superuser}  bypassrls=${role.bypassrls}`);
    if (role.superuser || role.bypassrls) {
      // Not a policy defect, but it makes the policies decorative for this
      // connection, which is indistinguishable from having none.
      problems.push(
        `the connecting role '${role.role}' bypasses RLS (superuser=${role.superuser}, ` +
          `bypassrls=${role.bypassrls}); the application must connect as a NOBYPASSRLS role ` +
          `or the policies never apply to it`,
      );
    }

    console.log('\nTable posture:');
    for (const t of await posture(pool, PREAUTH_TABLES)) {
      if (!t.exists) {
        console.log(`  ${t.table}: MISSING`);
        problems.push(`table '${t.table}' does not exist — migrations are not fully applied`);
        continue;
      }
      const flags = `rls=${t.rowSecurityEnabled} forced=${t.rowSecurityForced} policies=${t.policyCount}`;
      const ok = t.rowSecurityEnabled && t.rowSecurityForced && t.policyCount > 0;
      console.log(`  ${t.table}: ${ok ? 'OK' : 'GAP'}  ${flags}`);
      if (!t.rowSecurityEnabled) problems.push(`'${t.table}' has row-level security disabled`);
      else if (!t.rowSecurityForced) problems.push(`'${t.table}' does not FORCE row-level security — the owner bypasses it`);
      if (t.policyCount === 0) problems.push(`'${t.table}' has RLS enabled but no policy, which denies everything`);
    }

    console.log('');
    if (problems.length === 0) {
      console.log('RLS posture OK on all checked tables.');
      console.log(
        'Note: this proves the policies are present and forced. It does NOT prove they ' +
          'isolate correctly — that is rls.spec.ts, which needs a disposable Postgres.',
      );
    } else {
      console.error(`RLS posture FAILED — ${problems.length} problem(s):`);
      for (const p of problems) console.error(`  - ${p}`);
      process.exitCode = 1;
    }
  } finally {
    await pool.end();
  }
}

void main();
