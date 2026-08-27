/** Debug: which tenant owns remittance rows. */
import 'dotenv/config';
import { Pool } from 'pg';

async function main() {
  const url = process.env.DATABASE_URL!;
  const pool = new Pool({
    connectionString: url,
    ssl: url.includes('localhost') ? undefined : { rejectUnauthorized: false },
  });
  const c = await pool.connect();
  try {
    const byTenant = await c.query(
      `SELECT tenant_id::text, count(*)::int AS n FROM remittance GROUP BY 1 ORDER BY n DESC`,
    );
    console.log('remittance by tenant:', JSON.stringify(byTenant.rows));
    const tenants = await c.query(
      `SELECT id::text, slug, name FROM tenant WHERE id::text IN (
         'ac946e7c-2d90-4443-941a-4c7f45258bc4',
         '00000000-0000-4000-8000-000000000001'
       ) OR slug ILIKE '%demo%' OR slug ILIKE '%medexa%' LIMIT 20`,
    );
    console.log('known tenants:', JSON.stringify(tenants.rows));
    const sample = await c.query(
      `SELECT id::text, tenant_id::text, payment_reference FROM remittance LIMIT 3`,
    );
    console.log('sample:', JSON.stringify(sample.rows));
  } finally {
    c.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
