const { PrismaClient } = require("@prisma/client");
const { PrismaPg } = require("@prisma/adapter-pg");
const { Pool } = require("pg");
const { randomUUID } = require("crypto");

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const p = new PrismaClient({ adapter: new PrismaPg(pool) });
const CASE = "15463a8d-493f-48df-9879-65c79b86e335";
const PATIENT = "a11a1111-1111-4111-8111-111111111111";
const TENANT = "ac946e7c-2d90-4443-941a-4c7f45258bc4";

(async () => {
  const cols = await p.$queryRawUnsafe(
    `SELECT column_name, is_nullable, data_type FROM information_schema.columns
     WHERE table_name='patient' AND (column_name LIKE '%emirates%' OR column_name IN ('mrn','full_name'))
     ORDER BY 1`,
  );
  console.log(cols);

  const before = await p.$queryRawUnsafe(
    `SELECT id, mrn, emirates_id FROM patient WHERE id = $1::uuid`,
    PATIENT,
  );
  console.log("before", before);

  await p.$executeRawUnsafe(
    `UPDATE patient
     SET emirates_id = COALESCE(NULLIF(emirates_id, ''), '784-1990-1234567-1')
     WHERE id = $1::uuid`,
    PATIENT,
  );

  // Also ensure facility license on tenant for SenderID/ProviderID
  const tenantCols = await p.$queryRawUnsafe(
    `SELECT column_name FROM information_schema.columns WHERE table_name='tenant' AND column_name LIKE '%licen%' OR (table_name='tenant' AND column_name LIKE '%facility%')`,
  );
  console.log("tenant facility cols", tenantCols);
  const tenant = await p.$queryRawUnsafe(
    `SELECT * FROM tenant WHERE id = $1::uuid`,
    TENANT,
  );
  const t = tenant[0] || {};
  console.log(
    "tenant keys",
    Object.keys(t).filter((k) => /licen|facility|sender/i.test(k)),
    Object.fromEntries(
      Object.entries(t).filter(([k]) => /licen|facility|sender/i.test(k)),
    ),
  );

  if ("facility_license" in t && !t.facility_license) {
    await p.$executeRawUnsafe(
      `UPDATE tenant SET facility_license = 'DHA-F-0001009' WHERE id = $1::uuid`,
      TENANT,
    );
    console.log("set facility_license");
  }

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
  console.log("submit", submit.status, (await submit.text()).slice(0, 900));

  if (submit.status < 300 || submit.status === 202) {
    const ack = await fetch(
      `http://localhost:3000/api/v1/cases/${CASE}/submission/acknowledge`,
      { method: "POST", headers: H },
    );
    console.log("ack", ack.status, (await ack.text()).slice(0, 400));
  }
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await p.$disconnect();
    await pool.end();
  });
