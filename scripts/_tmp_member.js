const { PrismaClient } = require("@prisma/client");
const { PrismaPg } = require("@prisma/adapter-pg");
const { Pool } = require("pg");
const { randomUUID } = require("crypto");

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const p = new PrismaClient({ adapter: new PrismaPg(pool) });
const CASE = "15463a8d-493f-48df-9879-65c79b86e335";
const TENANT = "ac946e7c-2d90-4443-941a-4c7f45258bc4";

(async () => {
  const row = await p.$queryRawUnsafe(
    `SELECT c.id AS case_id, c.patient_id, c.coverage_id,
            cov.id AS cov_id, cov.member_id, cov.payer_id
     FROM "case" c
     LEFT JOIN coverage cov ON cov.id = c.coverage_id
     WHERE c.id = $1::uuid`,
    CASE,
  );
  console.log("case/coverage", JSON.stringify(row, null, 2));

  const covCols = await p.$queryRawUnsafe(
    `SELECT column_name, is_nullable, data_type FROM information_schema.columns
     WHERE table_name='coverage' AND column_name LIKE '%member%' ORDER BY 1`,
  );
  console.log("member cols", covCols);

  // Ensure member_id is set for CLM-1009 coverage
  if (row[0]?.cov_id) {
    await p.$executeRawUnsafe(
      `UPDATE coverage SET member_id = COALESCE(NULLIF(member_id, ''), 'MEM-CLM-1009') WHERE id = $1::uuid`,
      row[0].cov_id,
    );
    console.log("updated coverage", row[0].cov_id);
  } else if (row[0]?.patient_id) {
    // find any coverage for patient/tenant and link
    const covs = await p.$queryRawUnsafe(
      `SELECT id, member_id FROM coverage WHERE tenant_id = $1::uuid AND patient_id = $2::uuid LIMIT 5`,
      TENANT,
      row[0].patient_id,
    );
    console.log("patient coverages", covs);
  }

  const after = await p.$queryRawUnsafe(
    `SELECT cov.id, cov.member_id FROM "case" c
     LEFT JOIN coverage cov ON cov.id = c.coverage_id
     WHERE c.id = $1::uuid`,
    CASE,
  );
  console.log("after", after);

  const H = {
    "x-tenant-id": TENANT,
    "x-user-sub": "test-dev-user",
    Accept: "application/json",
  };
  await fetch(`http://localhost:3000/api/v1/cases/${CASE}/submission/scrub`, {
    method: "POST",
    headers: H,
  });
  const get = await fetch(`http://localhost:3000/api/v1/cases/${CASE}/submission`, {
    headers: H,
  });
  const etag = get.headers.get("etag") || "*";
  const submit = await fetch(`http://localhost:3000/api/v1/cases/${CASE}/submission`, {
    method: "POST",
    headers: { ...H, "Idempotency-Key": randomUUID(), "If-Match": etag },
  });
  console.log("submit", submit.status, (await submit.text()).slice(0, 800));
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await p.$disconnect();
    await pool.end();
  });
