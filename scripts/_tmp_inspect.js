const { PrismaClient } = require('@prisma/client');
const { PrismaPg } = require('@prisma/adapter-pg');
const { Pool } = require('pg');

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const p = new PrismaClient({ adapter: new PrismaPg(pool) });

(async () => {
  const def = await p.$queryRawUnsafe(
    `SELECT pg_get_functiondef('trg_audit_event_chain'::regproc) AS def`,
  );
  console.log(def[0].def);
})()
  .catch((e) => console.error(e))
  .finally(async () => {
    await p.$disconnect();
    await pool.end();
  });
