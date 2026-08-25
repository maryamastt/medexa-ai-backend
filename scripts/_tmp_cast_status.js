const { PrismaClient } = require("@prisma/client");
const { PrismaPg } = require("@prisma/adapter-pg");
const { Pool } = require("pg");
const { randomUUID } = require("crypto");

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const p = new PrismaClient({ adapter: new PrismaPg(pool) });

async function run(label, sql) {
  try {
    await p.$executeRawUnsafe(sql);
    console.log("OK", label);
  } catch (e) {
    console.error("FAIL", label, (e.message || String(e)).slice(0, 350));
  }
}

(async () => {
  // Show distinct status values currently stored
  const vals = await p.$queryRawUnsafe(
    `SELECT DISTINCT status::text AS status FROM claim_submission LIMIT 20`,
  );
  console.log("claim_submission.status values", vals);

  await run(
    "claim_submission.status -> ClaimSubmissionStatus",
    `ALTER TABLE claim_submission
       ALTER COLUMN status TYPE "ClaimSubmissionStatus"
       USING (
         CASE lower(status::text)
           WHEN 'scrubbing' THEN 'Scrubbing'::"ClaimSubmissionStatus"
           WHEN 'submitted' THEN 'Submitted'::"ClaimSubmissionStatus"
           WHEN 'acknowledged' THEN 'Acknowledged'::"ClaimSubmissionStatus"
           WHEN 'rejected' THEN 'Rejected'::"ClaimSubmissionStatus"
           WHEN 'draft' THEN 'Scrubbing'::"ClaimSubmissionStatus"
           ELSE 'Scrubbing'::"ClaimSubmissionStatus"
         END
       );`,
  );

  // case.submission_status
  const caseVals = await p.$queryRawUnsafe(
    `SELECT DISTINCT submission_status::text AS v FROM "case" LIMIT 20`,
  ).catch(() => []);
  console.log("case.submission_status values", caseVals);

  await run(
    "case.submission_status -> CaseSubmissionStatus",
    `ALTER TABLE "case"
       ALTER COLUMN submission_status TYPE "CaseSubmissionStatus"
       USING (
         CASE lower(submission_status::text)
           WHEN 'notready' THEN 'NotReady'::"CaseSubmissionStatus"
           WHEN 'not_ready' THEN 'NotReady'::"CaseSubmissionStatus"
           WHEN 'ready' THEN 'Ready'::"CaseSubmissionStatus"
           WHEN 'submitted' THEN 'Submitted'::"CaseSubmissionStatus"
           WHEN 'acknowledged' THEN 'Acknowledged'::"CaseSubmissionStatus"
           WHEN 'rejected' THEN 'Rejected'::"CaseSubmissionStatus"
           ELSE 'NotReady'::"CaseSubmissionStatus"
         END
       );`,
  );

  // Probe submit
  const H = {
    "x-tenant-id": "ac946e7c-2d90-4443-941a-4c7f45258bc4",
    "x-user-sub": "test-dev-user",
    Accept: "application/json",
  };
  await fetch(
    "http://localhost:3000/api/v1/cases/15463a8d-493f-48df-9879-65c79b86e335/submission/scrub",
    { method: "POST", headers: H },
  );
  const get = await fetch(
    "http://localhost:3000/api/v1/cases/15463a8d-493f-48df-9879-65c79b86e335/submission",
    { headers: H },
  );
  const subText = await get.text();
  console.log("get", get.status, subText.slice(0, 200), "etag", get.headers.get("etag"));
  let etag = get.headers.get("etag") || "*";
  try {
    const j = JSON.parse(subText);
    if (j.etag) etag = j.etag;
  } catch {}

  const submit = await fetch(
    "http://localhost:3000/api/v1/cases/15463a8d-493f-48df-9879-65c79b86e335/submission",
    {
      method: "POST",
      headers: {
        ...H,
        "Idempotency-Key": randomUUID(),
        "If-Match": etag,
      },
    },
  );
  console.log("submit", submit.status, (await submit.text()).slice(0, 700));
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await p.$disconnect();
    await pool.end();
  });
