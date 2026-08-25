const { PrismaClient } = require("@prisma/client");
const { PrismaPg } = require("@prisma/adapter-pg");
const { Pool } = require("pg");

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const p = new PrismaClient({ adapter: new PrismaPg(pool) });

(async () => {
  const info = await p.$queryRawUnsafe(
    `SELECT data_type, udt_name FROM information_schema.columns
     WHERE table_name='resubmission' AND column_name='resubmission_type'`,
  );
  console.log("resubmission_type col", info);

  if (info[0]?.udt_name !== "ResubmissionType") {
    await p.$executeRawUnsafe(`
      ALTER TABLE resubmission
        ALTER COLUMN resubmission_type DROP DEFAULT;
      ALTER TABLE resubmission
        ALTER COLUMN resubmission_type TYPE "ResubmissionType"
        USING (
          CASE
            WHEN resubmission_type::text ILIKE 'internal%' THEN 'InternalComplaint'::"ResubmissionType"
            ELSE 'Correction'::"ResubmissionType"
          END
        );
    `);
    console.log("resubmission_type cast OK");
  } else {
    console.log("already ResubmissionType");
  }
})()
  .catch((e) => {
    console.error(String(e.message || e).slice(0, 400));
    process.exitCode = 1;
  })
  .finally(async () => {
    await p.$disconnect();
    await pool.end();
  });
