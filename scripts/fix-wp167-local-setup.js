/**
 * One-shot local fix for WP-167 / WP-169 / WP-177 FE check-in flows.
 *
 * Run from backend repo (Postgres must be up, .env with DATABASE_URL):
 *   node scripts/fix-wp167-local-setup.js
 *
 * Then restart Nest: npm run start:dev
 */
require('dotenv/config');
const { execSync } = require('child_process');
const { Pool } = require('pg');
const { randomUUID } = require('crypto');

const TENANT = process.env.FE_DEMO_TENANT_ID ?? 'ac946e7c-2d90-4443-941a-4c7f45258bc4';
const USER_SUB = process.env.FE_DEMO_USER_SUB ?? 'test-dev-user';
const FACILITY_CODE = 'DHA-F-0001009';
const FACILITY_NAME = 'FE Demo Clinic';
const EMIRATES_ID = '784-1995-6667778-0';
const PATIENT_ID = 'a11a1111-1111-4111-8111-111111111111';
const NOTE_ID = 'f66f6666-6666-4666-8666-666666666009';
const CLINICIAN_USER_ID = 'f77f7777-7777-4777-8777-777777777001';
const CLINICIAN_SUB = 'DHA-P-1234567';
const PATIENT_DOB = '1995-06-06';
const APP_USER_ID = 'c33c3333-3333-4333-8333-333333333333';
const BASE = (process.env.API_BASE_URL ?? 'http://localhost:3000').replace(/\/+$/, '');

const PERMISSIONS = [
  'eligibility:read',
  'eligibility:run',
  'eligibility:bypass',
  'visits:write',
  'notes:read',
];

function log(step, msg) {
  console.log(`\n[${step}] ${msg}`);
}

async function runSql(pool, label, sql) {
  try {
    await pool.query(sql);
    console.log('  OK', label);
  } catch (error) {
    console.error('  FAIL', label, error.message?.slice(0, 300));
    throw error;
  }
}

async function applySchemaFixes(pool) {
  log('2/5', 'TypeORM migrations');
  try {
    execSync('npm run migration:run', { stdio: 'inherit' });
  } catch {
    console.warn('  WARN migration:run failed — continuing with additive SQL fixes');
  }

  log('3/5', 'Additive schema + column alignment');

  await runSql(pool, 'audit_logs table', `
    CREATE TABLE IF NOT EXISTS audit_logs (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "userId" varchar NOT NULL,
      "tenantId" varchar NOT NULL,
      action varchar NOT NULL,
      resource varchar NOT NULL,
      metadata jsonb,
      "createdAt" timestamp NOT NULL DEFAULT NOW()
    );
  `);

  // Entity expects resolved_by_id; older migration created resolved_by.
  await runSql(pool, 'eligibility_check.resolved_by_id', `
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'eligibility_check' AND column_name = 'resolved_by'
      ) AND NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'eligibility_check' AND column_name = 'resolved_by_id'
      ) THEN
        ALTER TABLE eligibility_check RENAME COLUMN resolved_by TO resolved_by_id;
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'eligibility_check' AND column_name = 'resolved_by_id'
      ) THEN
        ALTER TABLE eligibility_check ADD COLUMN resolved_by_id uuid NULL;
      END IF;
    END $$;
  `);

  await runSql(pool, 'eligibility_check_item.rule_text', `
    ALTER TABLE eligibility_check_item ADD COLUMN IF NOT EXISTS rule_text varchar(255) NOT NULL DEFAULT '';
  `);

  await runSql(pool, 'visit.registered_on', `
    ALTER TABLE visit ADD COLUMN IF NOT EXISTS registered_on date NULL;
    UPDATE visit SET registered_on = checked_in_at::date WHERE registered_on IS NULL AND checked_in_at IS NOT NULL;
  `);

  await runSql(pool, 'patient.date_of_birth (eligibility demographics)', `
    UPDATE patient
    SET date_of_birth = '${PATIENT_DOB}'::date,
        gender = COALESCE(gender, 'Male'),
        updated_at = NOW()
    WHERE tenant_id = '${TENANT}'::uuid
      AND id = '${PATIENT_ID}'::uuid;
  `);
}

async function seedDemoArtifacts(pool) {
  log('4/6', 'Clinician mapping + signed note (WP-177)');

  await runSql(pool, 'clinician app_user (terminology CLINICIAN map)', `
    INSERT INTO app_user (
      id, tenant_id, cognito_sub, email, display_name, status, created_by, updated_by, created_at, updated_at
    )
    VALUES (
      '${CLINICIAN_USER_ID}'::uuid,
      '${TENANT}'::uuid,
      '${CLINICIAN_SUB}',
      'clinician.demo@medexa.local',
      'Dr Demo Clinician',
      'ACTIVE',
      'fix-wp167-local-setup',
      'fix-wp167-local-setup',
      NOW(),
      NOW()
    )
    ON CONFLICT (cognito_sub) DO UPDATE SET
      tenant_id = EXCLUDED.tenant_id,
      display_name = EXCLUDED.display_name,
      status = 'ACTIVE',
      updated_at = NOW();
  `);

  await runSql(pool, 'WP-177 signed consultation note', `
    UPDATE consultation_note
    SET status = 'SIGNED',
        signed_at = COALESCE(signed_at, NOW()),
        signed_by = '${APP_USER_ID}'::uuid,
        signer_licence_id = '${CLINICIAN_SUB}',
        updated_at = NOW()
    WHERE id = '${NOTE_ID}'::uuid
      AND tenant_id = '${TENANT}'::uuid;
  `);
}

async function grantPermissions(pool) {
  log('5/6', 'FE demo user permissions + seed data');
  const scopes = JSON.stringify(PERMISSIONS);
  const roleId = 'dddddddd-dddd-4ddd-8ddd-dddddddd0001';

  await runSql(pool, 'facility row', `
    INSERT INTO facility (id, tenant_id, code, name, active, created_at, updated_at)
    VALUES (
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001'::uuid,
      '${TENANT}'::uuid,
      '${FACILITY_CODE}',
      '${FACILITY_NAME}',
      true,
      NOW(),
      NOW()
    )
    ON CONFLICT (tenant_id, code) DO UPDATE SET
      name = EXCLUDED.name,
      active = true,
      updated_at = NOW();
  `);

  await runSql(pool, 'role FE_CHECKIN', `
    INSERT INTO role (id, key, name, description, scopes, is_system)
    VALUES (
      '${roleId}'::uuid,
      'FE_CHECKIN',
      'FE Check-in',
      'WP-167/169 check-in permissions',
      '${scopes.replace(/'/g, "''")}'::jsonb,
      true
    )
    ON CONFLICT (key) DO UPDATE SET scopes = EXCLUDED.scopes;
  `);

  const user = await pool.query(
    `SELECT id::text FROM app_user WHERE cognito_sub = $1 LIMIT 1`,
    [USER_SUB],
  );
  if (!user.rows[0]) {
    console.warn(`  WARN app_user ${USER_SUB} missing — run: npm run seed`);
  } else {
    await runSql(pool, 'user_role mapping', `
      INSERT INTO user_role (id, tenant_id, user_id, role_id, assigned_at)
      VALUES (
        'eeeeeeee-eeee-4eee-8eee-eeeeeeee0001'::uuid,
        '${TENANT}'::uuid,
        '${user.rows[0].id}'::uuid,
        '${roleId}'::uuid,
        NOW()
      )
      ON CONFLICT (tenant_id, user_id, role_id) DO NOTHING;
    `);
  }

  try {
    execSync('npm run seed', { stdio: 'inherit' });
  } catch {
    console.warn('  WARN npm run seed failed — continue if patient already exists');
  }

  try {
    execSync('npm run seed:fe-demo-qa-patients', { stdio: 'inherit' });
  } catch {
    console.warn('  WARN seed:fe-demo-qa-patients failed — WP-169 patients may be missing on demo tenant');
  }
}

async function api(method, path, body, extraHeaders = {}) {
  const headers = {
    Accept: 'application/json',
    'x-tenant-id': TENANT,
    'x-user-sub': USER_SUB,
    ...extraHeaders,
  };
  const init = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    if (method === 'POST') headers['Idempotency-Key'] = randomUUID();
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`${BASE}${path}`, init);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
  return { status: res.status, json, text: text.slice(0, 400) };
}

async function smokeTest() {
  log('6/6', 'Smoke tests (Nest must be running on ' + BASE + ')');

  const health = await api('GET', '/api/v1/health');
  console.log('  health', health.status, health.status === 200 ? 'OK' : health.text);

  const facilities = await api('GET', '/api/v1/facilities?active=true');
  console.log('  facilities', facilities.status, Array.isArray(facilities.json) ? `${facilities.json.length} row(s)` : facilities.text);

  const lookup = await api('POST', '/api/v1/patients/lookup', {
    type: 'EMIRATES_ID',
    value: EMIRATES_ID,
  });
  console.log('  patient lookup', lookup.status, lookup.json?.id ? lookup.json.id : lookup.text);

  if (lookup.status !== 200 || !lookup.json?.id) {
    console.log('\n  SKIP visit create — fix lookup first (permissions / seed)');
    return;
  }

  const coverages = await api('GET', `/api/v1/coverages?patientId=${encodeURIComponent(lookup.json.id)}`);
  const coverageId = coverages.json?.data?.[0]?.rowId ?? null;
  console.log('  coverages', coverages.status, coverageId ?? 'self-pay path');

  const visitBody = {
    emiratesId: EMIRATES_ID,
    coverageId,
    selfPay: !coverageId,
    facilityId: FACILITY_CODE,
    department: `General Medicine ${Date.now()}`,
    visitType: 'WALK_IN',
    serviceType: '99213',
    serviceContextSource: 'MANUAL',
  };

  const visit = await api('POST', '/api/v1/visits', visitBody, {
    'x-eligibility-scenario': 'eligible',
  });
  console.log('  POST /visits', visit.status,
    visit.json?.eligibilityState ?? visit.json?.eligibilityOperation?.outcome ?? visit.text);

  const eligible =
    visit.json?.eligibilityState === 'ELIGIBLE'
    || visit.json?.eligibilityOperation?.outcome === 'ELIGIBLE';

  if (visit.status >= 200 && visit.status < 300 && visit.json?.id && eligible) {
    const encounter = await api('POST', '/api/v1/encounters', {
      patientId: visit.json.patientId,
      visitId: visit.json.id,
      class: 'OUTPATIENT',
      facilityId: FACILITY_CODE,
      clinician: CLINICIAN_SUB,
      period: { start: new Date().toISOString() },
    });
    console.log('  POST /encounters', encounter.status, encounter.json?.id ?? encounter.text);
  } else if (visit.json?.id) {
    console.log('  SKIP encounter — eligibility not ELIGIBLE (set PAYER_PROVIDER=mock in backend .env and restart Nest)');
  }

  const noteExport = await api('GET', `/api/v1/notes/${NOTE_ID}/export?format=json`);
  console.log('  GET /notes/export (WP-177)', noteExport.status, noteExport.json?.status ?? noteExport.text);
}

function warnEnv() {
  const fs = require('fs');
  const path = require('path');
  const envPath = path.join(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) {
    console.warn('\n  WARN: backend .env missing — copy .env.example and set DATABASE_URL, PAYER_PROVIDER=mock');
    return;
  }
  const text = fs.readFileSync(envPath, 'utf8');
  const payer = (text.match(/^PAYER_PROVIDER=(.*)$/m)?.[1] ?? 'mock').trim().toLowerCase();
  const auth = (text.match(/^AUTH_REQUIRED=(.*)$/m)?.[1] ?? 'false').trim().toLowerCase();
  if (payer !== 'mock') {
    console.warn('\n  WARN: PAYER_PROVIDER is not "mock" — eligibility will stay PENDING locally. Set PAYER_PROVIDER=mock and restart Nest.');
  }
  if (auth === 'true') {
    console.warn('\n  WARN: AUTH_REQUIRED=true — FE proxy needs matching tokens or set AUTH_REQUIRED=false for local QA.');
  }
}

async function main() {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is not set. Copy .env.example to .env first.');
  }

  warnEnv();

  log('1/6', 'Connecting to Postgres');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  await pool.query('SELECT 1');
  console.log('  OK connected');

  await applySchemaFixes(pool);
  await seedDemoArtifacts(pool);
  await grantPermissions(pool);
  await pool.end();

  try {
    execSync('npm run seed:eligibility-qa', { stdio: 'inherit' });
  } catch {
    console.warn('  WARN seed:eligibility-qa failed — WP-169 QA scenarios may be unavailable');
  }

  await smokeTest();

  console.log(`
Done. Next steps:
  1. Backend .env MUST include:  PAYER_PROVIDER=mock   AUTH_REQUIRED=false
  2. Restart Nest: npm run start:dev
  3. FE .env.local → localhost:3000, tenant ${TENANT}, user ${USER_SUB}
  4. Restart FE:  cd Medexa-FE-AST-Team; $env:PORT=3001; npm run dev

Manual UI (WP-167 + WP-177 on demo tenant):
  Check-in: http://localhost:3001/new-medexa/check-in
  Patient:  ${EMIRATES_ID}
  Facility: ${FACILITY_CODE}
  Note export (WP-177): http://localhost:3001/new-medexa/consultation-note?backendNoteId=${NOTE_ID}

WP-169 emergency bypass (QA tenant after seed:eligibility-qa):
  Tenant: 0ba0e864-a355-4ee1-8542-1c7f2f3ca492
  User:   eligibility-qa-reviewer
  Patient EMERGENCY: 784-1994-0000004-4

Automated FE tests:
  cd Medexa-FE-AST-Team
  $env:RUN_LIVE_WORKFLOW_TESTS="true"
  $env:NEXT_PUBLIC_TENANT_ID="0ba0e864-a355-4ee1-8542-1c7f2f3ca492"
  $env:NEXT_PUBLIC_API_DEV_USER_SUB="eligibility-qa-reviewer"
  npx vitest run tests/integration/wp167-wp177-flow.test.ts
`);
}

main().catch((error) => {
  console.error('\nSetup failed:', error.message ?? error);
  process.exitCode = 1;
});
