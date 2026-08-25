const { PrismaClient } = require("@prisma/client");
const { PrismaPg } = require("@prisma/adapter-pg");
const { Pool } = require("pg");

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const p = new PrismaClient({ adapter: new PrismaPg(pool) });

(async () => {
  const cols = await p.$queryRawUnsafe(
    `SELECT column_name, data_type, udt_name, is_nullable
     FROM information_schema.columns
     WHERE table_name='diagnosis'
     ORDER BY ordinal_position`,
  );
  console.log(JSON.stringify(cols, null, 2));
  const enums = await p.$queryRawUnsafe(
    `SELECT e.enumlabel
     FROM pg_type t
     JOIN pg_enum e ON t.oid = e.enumtypid
     WHERE t.typname = 'DiagnosisType'
     ORDER BY e.enumsortorder`,
  );
  console.log("DiagnosisType", enums);
  const icd = await p.$queryRawUnsafe(
    `SELECT code FROM dict_icd10cm WHERE code IN ('J06.9','J06.9 ') LIMIT 5`,
  ).catch((e) => ({ err: e.message }));
  console.log("icd", icd);
})()
  .catch((e) => console.error(e))
  .finally(async () => {
    await p.$disconnect();
    await pool.end();
  });
