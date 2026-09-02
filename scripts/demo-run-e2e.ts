/**
 * End-to-end demo_run smoke — all four patient profiles.
 * Run: DEMO_RUN_ENABLED=true npm run demo-run:e2e
 * Uses port 8001 by default (DEMO_E2E_BASE_URL) to avoid clashing with local :8000 dev.
 */
import 'dotenv/config';
import { DEMO_PATIENT_PROFILES } from '../src/modules/demo_run/profiles/demo-patient-profiles';
import {
  DEMO_RUN_FACILITY_ID,
  DEMO_RUN_TENANT_ID,
} from '../src/modules/demo_run/demo-run.constants';

const BASE = (process.env.DEMO_E2E_BASE_URL ?? 'http://127.0.0.1:8001/api/v1').replace(/\/+$/, '');
const TENANT = DEMO_RUN_TENANT_ID;
const USER_SUB = process.env.DEMO_E2E_USER_SUB ?? 'eligibility-qa-reviewer';
const RUN_TAG = Date.now().toString(36);

type Json = Record<string, unknown>;

const failures: string[] = [];

function hdrs(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'content-type': 'application/json',
    'x-tenant-id': TENANT,
    'x-user-sub': USER_SUB,
    ...extra,
  };
}

async function api<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: T }> {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: hdrs(),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json: T;
  try {
    json = (await res.json()) as T;
  } catch {
    json = {} as T;
  }
  return { status: res.status, json };
}

function fail(step: string, detail: string): never {
  failures.push(`${step}: ${detail}`);
  throw new Error(`${step}: ${detail}`);
}

function assertOk(step: string, status: number, expected: number | number[], json: unknown): void {
  const ok = Array.isArray(expected) ? expected.includes(status) : status === expected;
  if (!ok) {
    fail(step, `HTTP ${status} — ${JSON.stringify(json).slice(0, 400)}`);
  }
}

async function lookupCoverage(emiratesId: string): Promise<string> {
  const lookup = await api<Json>('POST', '/patients/lookup', {
    type: 'EMIRATES_ID',
    value: emiratesId,
  });
  assertOk('patients/lookup', lookup.status, 200, lookup.json);
  const patientId = lookup.json.id as string | undefined;
  if (!patientId) fail('patients/lookup', 'missing patient id');

  const cov = await fetch(`${BASE}/coverages?patientId=${encodeURIComponent(patientId)}`, {
    headers: hdrs(),
  });
  const covJson = (await cov.json()) as unknown;
  assertOk('coverages', cov.status, 200, covJson);
  const rows = Array.isArray(covJson) ? covJson : (covJson as Json).data;
  if (!Array.isArray(rows) || !rows[0]) fail('coverages', 'no coverage row');
  const coverageId = (rows[0].id ?? rows[0].rowId) as string | undefined;
  if (!coverageId) fail('coverages', 'coverage row missing id');
  return coverageId;
}

async function registerVisit(profileKey: string, emiratesId: string, coverageId: string): Promise<Json> {
  const reg = await api<Json>('POST', '/demo-run/check-in/register', {
    emiratesId,
    coverageId,
    facilityId: DEMO_RUN_FACILITY_ID,
    department: `Demo ${profileKey} ${RUN_TAG}`,
    visitType: 'WALK_IN',
    serviceType: '99213',
    serviceContextSource: 'MANUAL',
  });
  assertOk('check-in/register', reg.status, [200, 201], reg.json);
  return reg.json;
}

async function findCaseForVisit(visitId: string): Promise<string> {
  const wq = await api<{ data?: Json[] }>('GET', '/demo-run/work-queue');
  assertOk('work-queue', wq.status, 200, wq.json);
  const row = (wq.json.data ?? []).find((r) => r.visitId === visitId);
  if (!row?.id) fail('work-queue', `no case for visit ${visitId}`);
  return row.id as string;
}

async function scrubSubmitAck(caseId: string): Promise<void> {
  const scrub = await api('POST', `/cases/${caseId}/submission/scrub`);
  assertOk('scrub', scrub.status, 200, scrub.json);

  const sub = await api<Json>('GET', `/cases/${caseId}/submission`);
  const status = sub.status === 404 ? 'Scrubbing' : (sub.json.status as string | undefined);
  if (status === 'Acknowledged' || status === 'Rejected') {
    const resub = await api('POST', `/cases/${caseId}/submission/resubmit`, {
      resubmissionType: 'Correction',
      comment: `Demo e2e resubmit ${RUN_TAG}`,
    });
    assertOk('resubmit', resub.status, 202, resub.json);
  } else {
    const submit = await api('POST', `/cases/${caseId}/submission`);
    assertOk('submit', submit.status, 202, submit.json);
  }

  const ack = await api('POST', `/cases/${caseId}/submission/acknowledge`);
  assertOk('ack', ack.status, 200, ack.json);
}

async function waitForDenial(caseId: string, attempts = 15): Promise<Json | null> {
  for (let i = 0; i < attempts; i++) {
    const ctx = await api<{ data: Json | null }>('GET', `/demo-run/cases/${caseId}/denial-context`);
    if (ctx.json.data?.denialCaseId) return ctx.json.data;
    await sleep(500);
  }
  return null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function runProfile(profileKey: string): Promise<void> {
  const profile = DEMO_PATIENT_PROFILES.find((p) => p.key === profileKey);
  if (!profile) fail('profile', profileKey);

  console.log(`\n=== ${profileKey} (${profile.patientName}) ===`);
  const coverageId = await lookupCoverage(profile.emiratesId);
  const visit = await registerVisit(profileKey, profile.emiratesId, coverageId);
  const visitId = visit.id as string | undefined;
  if (!visitId) fail('check-in/register', 'missing visit id');
  const caseId = await findCaseForVisit(visitId);
  console.log(`  caseId=${caseId}`);

  if (profileKey === 'DEMO-2') {
    const docs = await api('POST', `/demo-run/cases/${caseId}/satisfy-clinical-docs`);
    assertOk('satisfy-clinical-docs', docs.status, [200, 201], docs.json);
    const preauth = await api('POST', `/demo-run/cases/${caseId}/evaluate-preauth`);
    assertOk('evaluate-preauth', preauth.status, [200, 201], preauth.json);
  }

  if (profileKey === 'DEMO-4') {
    await api('POST', `/demo-run/cases/${caseId}/evaluate-preauth`);
  }

  const eraCount = profile.remittanceKnobSets.length;
  for (let era = 0; era < eraCount; era++) {
    console.log(`  ERA cycle ${era + 1}/${eraCount}`);
    await scrubSubmitAck(caseId);

    if (profileKey === 'DEMO-3' && era === 0) {
      const denial = await waitForDenial(caseId);
      if (!denial?.denialCaseId) fail('denial-context', 'expected denial after full underpay ERA');
      const denialId = denial.denialCaseId as string;
      const pipe = await api('POST', `/demo-run/denials/${denialId}/run-pipeline`);
      assertOk('appeal-pipeline', pipe.status, 201, pipe.json);
      const mockSubmit = await api('POST', `/demo-run/denials/${denialId}/submit-appeal`);
      assertOk('submit-appeal', mockSubmit.status, 201, mockSubmit.json);
      const won = await api('POST', `/denials/${denialId}/resolve`, { outcome: 'won' });
      assertOk('resolve-won', won.status, [200, 201], won.json);
    }

    if (era < eraCount - 1) {
      const prep = await api('POST', `/demo-run/cases/${caseId}/prepare-claim-resubmit`);
      assertOk('prepare-claim-resubmit', prep.status, [200, 201], prep.json);
    }
  }

  const timeline = await api<{ data?: Json[] }>('GET', `/demo-run/cases/${caseId}/agent-timeline`);
  assertOk('agent-timeline', timeline.status, 200, timeline.json);
  const agents = new Set((timeline.json.data ?? []).map((d) => d.agent));
  console.log(`  agents: ${[...agents].join(', ')}`);
  if (!agents.has('eligibility')) fail('agent-timeline', 'missing eligibility agent');
  if (!agents.has('preauth')) fail('agent-timeline', 'missing preauth agent');
}

async function main(): Promise<void> {
  const status = await api<Json>('GET', '/demo-run/status');
  assertOk('demo-run/status', status.status, 200, status.json);
  if (!status.json.enabled) fail('demo-run/status', 'DEMO_RUN_ENABLED is false');

  for (const profile of DEMO_PATIENT_PROFILES) {
    try {
      await runProfile(profile.key);
      console.log(`  OK ${profile.key}`);
    } catch (err) {
      console.error(`  FAIL ${profile.key}:`, err instanceof Error ? err.message : err);
    }
  }

  if (failures.length) {
    console.error('\nFailures:');
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log('\nAll demo_run profiles passed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
