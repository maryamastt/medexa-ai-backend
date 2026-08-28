/**
 * Remap remittance/recon fixture rows onto DEV_TENANT_UUID (valid isUuid).
 * Skips immutable clinical tables.
 */
import 'dotenv/config';
import { Pool } from 'pg';

const FROM = '00000000-0000-0000-0000-000000000001';
const TO = '00000000-0000-4000-8000-000000000001';

const TABLES = [
  'patient',
  'coverage',
  'visit',
  'encounter',
  'remittance',
  'remit_line',
  'reconciliation',
  'variance',
  'recon_exception',
  'claim_submission',
  'case',
  'service_line',
  'agent_decision',
  'denial_case',
  'appeal',
  'shadow_comparison',
  'divergence',
  'graduation_cell',
  'learning_event',
  'payment_posting',
];

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL required');
    process.exit(1);
  }
  const pool = new Pool({
    connectionString: url,
    ssl: url.includes('localhost') ? undefined : { rejectUnauthorized: false },
  });
  const c = await pool.connect();
  try {
    for (const table of TABLES) {
      const exists = await c.query(
        `SELECT 1 FROM information_schema.tables
         WHERE table_schema='public' AND table_name=$1`,
        [table],
      );
      if (!exists.rowCount) continue;
      const has = await c.query(
        `SELECT 1 FROM information_schema.columns
         WHERE table_schema='public' AND table_name=$1 AND column_name='tenant_id'`,
        [table],
      );
      if (!has.rowCount) continue;
      try {
        const r = await c.query(
          `UPDATE "${table}" SET tenant_id = $1::uuid WHERE tenant_id = $2::uuid`,
          [TO, FROM],
        );
        console.log(`${table}: ${r.rowCount ?? 0}`);
      } catch (e) {
        console.warn(`${table}: SKIP ${e instanceof Error ? e.message : e}`);
      }
    }
    const rem = await c.query(
      `SELECT count(*)::int AS n FROM remittance WHERE tenant_id = $1::uuid AND deleted_at IS NULL`,
      [TO],
    );
    console.log('remittance on DEV:', rem.rows[0].n);
  } finally {
    c.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
