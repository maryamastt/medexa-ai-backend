const { PrismaClient } = require("@prisma/client");
const { PrismaPg } = require("@prisma/adapter-pg");
const { Pool } = require("pg");

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const p = new PrismaClient({ adapter: new PrismaPg(pool) });
const CASE = "20fd1674-3d9b-48f9-9ab5-f9e85dc9d080";
const TENANT = "ac946e7c-2d90-4443-941a-4c7f45258bc4";

(async () => {
  await p.$executeRawUnsafe(
    `UPDATE service_line SET clinician_id = 'DHA-P-1234567'
     WHERE case_id = $1::uuid AND (clinician_id IS NULL OR clinician_id = '' OR clinician_id = 'DR-BAD')`,
    CASE,
  );
  const cov = await p.$queryRawUnsafe(
    `SELECT c.coverage_id, c.patient_id FROM "case" c WHERE c.id = $1::uuid`,
    CASE,
  );
  if (cov[0]?.coverage_id) {
    await p.$executeRawUnsafe(
      `UPDATE coverage SET member_id = COALESCE(NULLIF(member_id, ''), 'MEM-CLM-1024') WHERE id = $1::uuid`,
      cov[0].coverage_id,
    );
  }
  if (cov[0]?.patient_id) {
    await p.$executeRawUnsafe(
      `UPDATE patient SET emirates_id = COALESCE(NULLIF(emirates_id, ''), '784-1985-6274091-3') WHERE id = $1::uuid`,
      cov[0].patient_id,
    );
  }
  console.log("CLM-1024 demo fields ready", cov[0]);
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await p.$disconnect();
    await pool.end();
  });
