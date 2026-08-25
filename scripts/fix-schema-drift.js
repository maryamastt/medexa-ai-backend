/**
 * Align Nest Supabase DB drift that breaks Group C + Group H live workflows.
 * Safe, additive fixes only (no prisma db push / data wipe).
 */
const { PrismaClient } = require("@prisma/client");
const { PrismaPg } = require("@prisma/adapter-pg");
const { Pool } = require("pg");
const { randomUUID } = require("crypto");

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

const BASE = "http://localhost:3000";
const TENANT = "ac946e7c-2d90-4443-941a-4c7f45258bc4";
const USER = "test-dev-user";
const CASE = "15463a8d-493f-48df-9879-65c79b86e335";
const PATIENT = "a11a1111-1111-4111-8111-111111111111";

async function run(label, sql) {
  try {
    await prisma.$executeRawUnsafe(sql);
    console.log("OK", label);
  } catch (e) {
    console.error("FAIL", label, (e.message || String(e)).slice(0, 400));
    throw e;
  }
}

async function call(method, pathName, body, extra = {}) {
  const headers = {
    "x-tenant-id": TENANT,
    "x-user-sub": USER,
    Accept: "application/json",
    ...extra,
  };
  const init = { method, headers };
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    headers["Idempotency-Key"] = randomUUID();
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`${BASE}${pathName}`, init);
  const text = await res.text();
  return { status: res.status, text: text.slice(0, 600) };
}

(async () => {
  await run(
    "DiagnosisType enum",
    `DO $$ BEGIN
      CREATE TYPE "DiagnosisType" AS ENUM ('Principal', 'Secondary', 'Admitting');
    EXCEPTION WHEN duplicate_object THEN NULL;
    END $$;`,
  );

  await run(
    "diagnosis.case_id nullable",
    `ALTER TABLE "diagnosis" ALTER COLUMN "case_id" DROP NOT NULL;`,
  );

  await run(
    "seed ICD J06.9",
    `INSERT INTO dict_icd10cm (code, description, active)
     VALUES ('J06.9', 'Acute upper respiratory infection, unspecified', true)
     ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description, active = true;`,
  );

  // prev_hash is TEXT (Prisma String); hash is BYTEA. Trigger must not COALESCE(text, bytea).
  await run(
    "fix trg_audit_event_chain",
    `
CREATE OR REPLACE FUNCTION public.trg_audit_event_chain()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
    prev_seq bigint;
    prev_hash_val bytea;
    canonical text;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.tenant_id::text, 0));

    SELECT sequence, hash INTO prev_seq, prev_hash_val
    FROM audit_event
    WHERE tenant_id = NEW.tenant_id
    ORDER BY sequence DESC
    LIMIT 1;

    NEW.sequence := COALESCE(prev_seq, 0) + 1;
    NEW.prev_hash := CASE
      WHEN prev_hash_val IS NULL THEN NULL
      ELSE encode(prev_hash_val, 'hex')
    END;

    canonical := concat_ws('|',
        NEW.tenant_id::text,
        COALESCE(NEW.case_id::text, ''),
        NEW.actor,
        NEW.action,
        COALESCE(NEW.detail, ''),
        COALESCE(NEW.reason_category, ''),
        COALESCE(NEW.reason_notes, ''),
        NEW.occurred_at::text,
        NEW.sequence::text
    );

    NEW.hash := digest(
      COALESCE(
        CASE
          WHEN NEW.prev_hash IS NULL OR NEW.prev_hash = '' THEN NULL
          ELSE decode(NEW.prev_hash, 'hex')
        END,
        ''::bytea
      ) || convert_to(canonical, 'UTF8'),
      'sha256'
    );

    RETURN NEW;
END;
$function$;
`,
  );

  const create = await call("POST", "/api/v1/encounters", {
    patientId: PATIENT,
    class: "OUTPATIENT",
    facilityId: "DHA-F-0001009",
    clinician: "DHA-P-1234567",
    period: { start: new Date().toISOString() },
  });
  console.log("create", create.status);

  const j = JSON.parse(create.text);
  const dx = await call(
    "PUT",
    `/api/v1/encounters/${j.id}/diagnoses`,
    {
      diagnoses: [
        { type: "PRINCIPAL", code: "J06.9", description: "URI", ordinal: 1 },
      ],
    },
    { "If-Match": String(j.version ?? 1) },
  );
  console.log("diagnoses", dx.status);

  const scrub = await call("POST", `/api/v1/cases/${CASE}/submission/scrub`);
  console.log("scrub", scrub.status, scrub.text.slice(0, 120));
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
