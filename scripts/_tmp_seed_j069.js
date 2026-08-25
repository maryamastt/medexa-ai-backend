const { PrismaClient } = require("@prisma/client");
const { PrismaPg } = require("@prisma/adapter-pg");
const { Pool } = require("pg");
const { randomUUID } = require("crypto");

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const p = new PrismaClient({ adapter: new PrismaPg(pool) });

const TENANT = "ac946e7c-2d90-4443-941a-4c7f45258bc4";
const USER = "test-dev-user";
const PATIENT = "a11a1111-1111-4111-8111-111111111111";

(async () => {
  await p.$executeRawUnsafe(
    `INSERT INTO dict_icd10cm (code, description, active)
     VALUES ('J06.9', 'Acute upper respiratory infection, unspecified', true)
     ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description, active = true`,
  );
  console.log("seeded J06.9");

  const H = {
    "x-tenant-id": TENANT,
    "x-user-sub": USER,
    Accept: "application/json",
    "Content-Type": "application/json",
    "Idempotency-Key": randomUUID(),
  };
  const c = await fetch("http://localhost:3000/api/v1/encounters", {
    method: "POST",
    headers: H,
    body: JSON.stringify({
      patientId: PATIENT,
      class: "OUTPATIENT",
      facilityId: "DHA-F-0001009",
      clinician: "DHA-P-1234567",
      period: { start: new Date().toISOString() },
    }),
  });
  const j = await c.json();
  console.log("create", c.status, j.id);

  const d = await fetch(`http://localhost:3000/api/v1/encounters/${j.id}/diagnoses`, {
    method: "PUT",
    headers: {
      ...H,
      "Idempotency-Key": randomUUID(),
      "If-Match": String(j.version ?? 1),
    },
    body: JSON.stringify({
      diagnoses: [{ type: "PRINCIPAL", code: "J06.9", description: "URI", ordinal: 1 }],
    }),
  });
  console.log("dx", d.status, (await d.text()).slice(0, 500));
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await p.$disconnect();
    await pool.end();
  });
