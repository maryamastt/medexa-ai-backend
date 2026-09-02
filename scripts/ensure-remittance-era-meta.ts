/**
 * One-shot: ensure remittance.era_meta exists (schema drift vs Prisma).
 * Run: npx ts-node --transpile-only scripts/ensure-remittance-era-meta.ts
 */
import 'dotenv/config';
import { Pool } from 'pg';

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
    const cols = await c.query(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'remittance'
       ORDER BY 1`,
    );
    const names = cols.rows.map((r: { column_name: string }) => r.column_name);
    console.log('remittance columns:', names.join(', '));
    if (!names.includes('era_meta')) {
      await c.query(
        `ALTER TABLE remittance ADD COLUMN IF NOT EXISTS era_meta JSONB NOT NULL DEFAULT '{}'::jsonb`,
      );
      console.log('ADDED remittance.era_meta');
    } else {
      console.log('era_meta already present');
    }
    const rem = await c.query(`SELECT count(*)::int AS n FROM remittance`);
    const recon = await c.query(`SELECT count(*)::int AS n FROM reconciliation`);
    console.log('counts remittance=', rem.rows[0].n, 'reconciliation=', recon.rows[0].n);
  } finally {
    c.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
