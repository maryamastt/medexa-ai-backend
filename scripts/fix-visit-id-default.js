/**
 * Local/dev fix: Prisma created visit columns as NOT NULL without DB DEFAULTs.
 * TypeORM CreateDateColumn / PrimaryGeneratedColumn expect defaults or app-assigned values.
 */
require('dotenv').config();
const { Client } = require('pg');

async function main() {
  const c = new Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  await c.query(`CREATE EXTENSION IF NOT EXISTS pgcrypto`);
  await c.query(
    `ALTER TABLE public.visit ALTER COLUMN id SET DEFAULT gen_random_uuid()`,
  );
  await c.query(
    `ALTER TABLE public.visit ALTER COLUMN created_at SET DEFAULT NOW()`,
  );
  await c.query(
    `ALTER TABLE public.visit ALTER COLUMN updated_at SET DEFAULT NOW()`,
  );
  const r = await c.query(
    `SELECT column_name, column_default
     FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'visit'
       AND column_name IN ('id', 'created_at', 'updated_at', 'created_by', 'updated_by')
     ORDER BY 1`,
  );
  console.log(JSON.stringify(r.rows, null, 2));
  await c.end();
}

main().catch((e) => {
  console.error(String(e && e.message ? e.message : e));
  process.exit(1);
});
