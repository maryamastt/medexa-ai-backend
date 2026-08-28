/**
 * Local-only Eligibility E2E runner (no secrets committed).
 * Reads auth from env: MEDEXA_USER_SUB, MEDEXA_TENANT_ID
 */
require('dotenv').config();

const BASE = process.env.MEDEXA_API_BASE || 'http://127.0.0.1:3000/api/v1';
const USER_SUB = process.env.MEDEXA_USER_SUB || 'eligibility-qa-reviewer';
const TENANT_ID =
  process.env.MEDEXA_TENANT_ID || '0ba0e864-a355-4ee1-8542-1c7f2f3ca492';
const EMIRATES_P1 = '784-1990-0000000-0';
const COVERAGE_C1 = 'bcf2aa87-d4c6-47bc-a976-be2e39ba4ac7';
const FACILITY = 'QA-FACILITY';
const RUN_TAG = `smoke-${Date.now()}`;

const failures = [];

function fail(message) {
  failures.push(message);
}

function headers(extra = {}) {
  return {
    'Content-Type': 'application/json',
    'x-user-sub': USER_SUB,
    'x-tenant-id': TENANT_ID,
    ...extra,
  };
}

async function api(method, path, body, extraHeaders = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: headers(extraHeaders),
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

async function createVisit(department) {
  return api('POST', '/visits', {
    emiratesId: EMIRATES_P1,
    coverageId: COVERAGE_C1,
    facilityId: FACILITY,
    department,
    visitType: 'SCHEDULED',
    serviceType: '99213',
    serviceContextSource: 'MANUAL',
  });
}

async function runEligibility(visitId, scenario) {
  return api(
    'POST',
    `/visits/${visitId}/eligibility`,
    undefined,
    scenario ? { 'x-eligibility-scenario': scenario } : {},
  );
}

function assert(condition, message) {
  if (!condition) fail(message);
}

async function main() {
  const health = await fetch(`${BASE}/health/ready`);
  assert(health.status === 200, `health expected 200 got ${health.status}`);

  const facilities = await api('GET', '/facilities?active=true');
  assert(facilities.status === 200, `facilities expected 200 got ${facilities.status}`);
  assert(Array.isArray(facilities.json) && facilities.json.length > 0, 'facilities list empty');

  const patient = await api('POST', '/patients/lookup', {
    type: 'EMIRATES_ID',
    value: EMIRATES_P1,
  });
  assert(patient.status === 200, `patient lookup expected 200 got ${patient.status}`);
  assert(patient.json?.id, 'patient lookup missing id');

  const pid = patient.json.id;
  const coverages = await api('GET', `/coverages?patientId=${pid}`);
  assert(coverages.status === 200, `coverages expected 200 got ${coverages.status}`);
  const coverageRows = Array.isArray(coverages.json?.data) ? coverages.json.data : [];
  assert(coverageRows.length > 0, 'coverages list empty');

  const orthoVisit = await createVisit(`Orthopaedics ${RUN_TAG}`);
  const physioVisit = await createVisit(`Physiotherapy ${RUN_TAG}`);
  assert(orthoVisit.status === 201 || orthoVisit.status === 200, `ortho visit ${orthoVisit.status}`);
  assert(physioVisit.status === 201 || physioVisit.status === 200, `physio visit ${physioVisit.status}`);

  const v1 = orthoVisit.json?.id;
  const v2 = physioVisit.json?.id;
  assert(v1 && v2, 'missing visit ids');
  assert(v1 !== v2, 'WP-168 V1 must differ from V2');

  const e1Res = await runEligibility(v1, 'eligible');
  const e2Res = await runEligibility(v2, 'eligible');
  assert(e1Res.status === 201 || e1Res.status === 200, `ortho eligibility ${e1Res.status}`);
  assert(e2Res.status === 201 || e2Res.status === 200, `physio eligibility ${e2Res.status}`);

  const e1 = e1Res.json?.id;
  const e2 = e2Res.json?.id;
  assert(e1 && e2, 'missing eligibility check ids');
  assert(e1 !== e2, 'WP-168 E1 must differ from E2');
  assert(e1Res.json?.outcome === 'ELIGIBLE', `ortho outcome ${e1Res.json?.outcome}`);
  assert(e2Res.json?.outcome === 'ELIGIBLE', `physio outcome ${e2Res.json?.outcome}`);

  const benefits = await api('GET', `/visits/${v1}/eligibility/benefits`);
  const history = await api('GET', `/visits/${v1}/eligibility/history`);
  assert(benefits.status === 200, `benefits expected 200 got ${benefits.status}`);
  assert(history.status === 200, `history expected 200 got ${history.status}`);

  const { Client } = require('pg');
  const db = new Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const visitRows = await db.query(
    `SELECT id, department, department_key, eligibility_state, eligibility_reference
     FROM visit WHERE id = ANY($1::uuid[])`,
    [[v1, v2]],
  );
  const checkRows = await db.query(
    `SELECT id, visit_id, department, outcome FROM eligibility_check WHERE id = ANY($1::uuid[])`,
    [[e1, e2]],
  );
  await db.end();

  const orthoRow = visitRows.rows.find((row) => row.id === v1);
  const physioRow = visitRows.rows.find((row) => row.id === v2);
  assert(orthoRow?.department?.toLowerCase().includes('orthopaedics'), 'ortho department mismatch');
  assert(physioRow?.department?.toLowerCase().includes('physiotherapy'), 'physio department mismatch');
  assert(orthoRow?.eligibility_reference, 'ortho visit missing eligibility_reference');
  assert(physioRow?.eligibility_reference, 'physio visit missing eligibility_reference');
  assert(
    orthoRow.eligibility_reference !== physioRow.eligibility_reference,
    'visit references must not cross departments',
  );

  const orthoCheck = checkRows.rows.find((row) => row.id === e1);
  const physioCheck = checkRows.rows.find((row) => row.id === e2);
  assert(orthoCheck?.visit_id === v1, 'E1 must belong to V1');
  assert(physioCheck?.visit_id === v2, 'E2 must belong to V2');

  const result = {
    ok: failures.length === 0,
    failures,
    wp168: { v1, v2, e1, e2, v1NotV2: v1 !== v2, e1NotE2: e1 !== e2 },
    db: { visits: visitRows.rows, checks: checkRows.rows },
  };
  console.log(JSON.stringify(result, null, 2));
  if (failures.length) process.exit(1);
}

main().catch((err) => {
  console.error('E2E_FAILED', err.message);
  process.exit(1);
});
