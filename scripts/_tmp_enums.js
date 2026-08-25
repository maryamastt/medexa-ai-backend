const { PrismaClient } = require("@prisma/client");
const { PrismaPg } = require("@prisma/adapter-pg");
const { Pool } = require("pg");

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const p = new PrismaClient({ adapter: new PrismaPg(pool) });

const ENUMS = {
  ClaimSubmissionStatus: ["Scrubbing", "Submitted", "Acknowledged", "Rejected"],
  CaseSubmissionStatus: ["NotReady", "Ready", "Submitted", "Acknowledged", "Rejected"],
  ResubmissionStatus: ["Submitted", "Acknowledged", "Rejected"],
  ResubmissionType: ["Correction", "InternalComplaint"],
  ScrubSeverity: ["Blocker", "Warning"],
  EclaimTransactionType: [
    "Claim.Submission",
    "Prior.Request",
    "Remittance.Advice",
    "Person.Register",
    "Electronic.Referral",
    "eRx.Request",
  ],
  DocumentKind: ["REFERRAL_LETTER", "LAB_REPORT", "IMAGING", "CLINICAL_NOTES", "CONSENT"],
  DocumentScanStatus: ["PENDING_SCAN", "CLEAN", "QUARANTINED"],
  EncounterType: ["Outpatient", "Inpatient", "Emergency", "DayCase"],
  ActivityCodeSystem: ["CPT", "DHA"],
  EligibilityOutcome: ["Pending", "Eligible", "Ambiguous", "NotEligible", "Bypassed"],
};

(async () => {
  for (const [name, values] of Object.entries(ENUMS)) {
    const labels = values.map((v) => `'${v.replace(/'/g, "''")}'`).join(", ");
    try {
      await p.$executeRawUnsafe(
        `DO $$ BEGIN CREATE TYPE "${name}" AS ENUM (${labels}); EXCEPTION WHEN duplicate_object THEN NULL; END $$;`,
      );
      console.log("OK enum", name);
    } catch (e) {
      console.log("FAIL enum", name, String(e.message).slice(0, 200));
    }
  }

  // Make supporting_document.case_id nullable if needed
  try {
    await p.$executeRawUnsafe(
      `ALTER TABLE "supporting_document" ALTER COLUMN "case_id" DROP NOT NULL`,
    );
    console.log("OK supporting_document.case_id nullable");
  } catch (e) {
    console.log("skip supporting_document.case_id", String(e.message).slice(0, 120));
  }

  // Align claim_submission.status to enum if it's text
  const cols = await p.$queryRawUnsafe(
    `SELECT column_name, data_type, udt_name, is_nullable
     FROM information_schema.columns
     WHERE table_name IN ('claim_submission','supporting_document','case')
       AND column_name IN ('status','case_id','scan_status','kind','submission_status')
     ORDER BY table_name, column_name`,
  );
  console.log(JSON.stringify(cols, null, 2));

  // List existing enum types
  const existing = await p.$queryRawUnsafe(
    `SELECT t.typname FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace
     WHERE n.nspname='public' AND t.typtype='e' ORDER BY 1`,
  );
  console.log(
    "enums:",
    existing.map((r) => r.typname).join(", "),
  );
})()
  .catch((e) => console.error(e))
  .finally(async () => {
    await p.$disconnect();
    await pool.end();
  });
