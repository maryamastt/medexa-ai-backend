/**
 * Live pipeline e2e — readiness, DEMO-1 posted, DEMO-2 doc-gate, DEMO-3 denials.
 * Run: LIVE_PIPELINE_ENABLED=true DEMO_RUN_ENABLED=true npm run live-pipeline:e2e
 */
import 'dotenv/config';
import { DEMO_RUN_TENANT_ID } from '../src/modules/demo_run/demo-run.constants';

const BASE = (process.env.LIVE_PIPELINE_E2E_BASE_URL ?? 'http://127.0.0.1:8000/api/v1').replace(
  /\/+$/,
  '',
);
const TENANT = DEMO_RUN_TENANT_ID;
const USER_SUB = process.env.LIVE_PIPELINE_E2E_USER_SUB ?? 'eligibility-qa-reviewer';

type Json = Record<string, unknown>;
const failures: string[] = [];

function hdrs(): Record<string, string> {
  return {
    'content-type': 'application/json',
    'x-tenant-id': TENANT,
    'x-user-sub': USER_SUB,
  };
}

async function api<T = Json>(method: string, path: string, body?: unknown) {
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

function stepRoute(steps: Json[], agent: string): string | undefined {
  const s = steps.find((x) => x.agent === agent);
  const data = (s?.data ?? {}) as Json;
  const routing = data.routing as Json | undefined;
  return routing?.takenRoute as string | undefined;
}

async function fullFlow(
  scenario: string,
  opts: { satisfyDocs?: boolean; stopBeforeSubmit?: boolean; stopAfterSatisfy?: boolean } = {},
) {
  const start = await api('POST', '/demo/run-live-pipeline/', { scenario });
  if (start.status !== 201 && start.status !== 200) {
    fail('start', JSON.stringify(start.json).slice(0, 300));
  }
  const opId = start.json.operationId as string;
  if (!opId) fail('start', 'missing operationId');

  let state = start.json;
  const confirm = await api('POST', `/demo/status/${opId}/confirm-eligibility/`);
  if (confirm.status >= 400) fail('confirm', JSON.stringify(confirm.json).slice(0, 300));
  state = confirm.json;

  if (opts.satisfyDocs) {
    const docs = await api('POST', `/demo/status/${opId}/satisfy-docs/`);
    if (docs.status >= 400) fail('satisfy-docs', JSON.stringify(docs.json).slice(0, 300));
    state = docs.json;
    if (opts.stopAfterSatisfy) return { opId, state };
  }

  if (opts.stopBeforeSubmit) return { opId, state };

  const submit = await api('POST', `/demo/status/${opId}/submit-claim/`);
  if (submit.status >= 400) fail('submit', JSON.stringify(submit.json).slice(0, 300));
  return { opId, state: submit.json };
}

async function main() {
  const readiness = await api('GET', '/demo/live-pipeline/readiness');
  if (readiness.status !== 200) fail('readiness', String(readiness.status));
  if ((readiness.json.blockers as string[])?.length) {
    fail('readiness', `blockers: ${(readiness.json.blockers as string[]).join(',')}`);
  }

  // DEMO-1 clean post
  const d1 = await fullFlow('DEMO-PA-APPROVE');
  const d1Steps = ((d1.state.result as Json)?.steps ?? []) as Json[];
  if (stepRoute(d1Steps, 'RECONCILIATION') !== 'posted') {
    fail('DEMO-1', `expected posted, got ${stepRoute(d1Steps, 'RECONCILIATION')}`);
  }

  // DEMO-2 doc gate stall
  const d2stall = await fullFlow('DEMO-PA-DOC-REQ', { stopBeforeSubmit: true });
  if (d2stall.state.runStatus !== 'AWAITING_DOC_SATISFACTION') {
    fail('DEMO-2 stall', String(d2stall.state.runStatus));
  }
  const d2steps = ((d2stall.state.result as Json)?.steps ?? []) as Json[];
  if (stepRoute(d2steps, 'PRE_AUTH') !== 'doc_gate') fail('DEMO-2 stall', 'no doc_gate');
  if (d2steps.some((s) => s.agent === 'CLAIM_SUBMISSION')) {
    fail('DEMO-2 stall', 'CLAIM_SUBMISSION should be absent');
  }

  // DEMO-2 resume to submit gate
  const d2resume = await fullFlow('DEMO-PA-DOC-REQ', {
    satisfyDocs: true,
    stopAfterSatisfy: true,
  });
  if (d2resume.state.runStatus !== 'AWAITING_SUBMIT') {
    fail('DEMO-2 resume', String(d2resume.state.runStatus));
  }
  const d2attempts = (d2resume.state.attempts ?? {}) as Json;
  const preAttempts = (d2attempts.PRE_AUTH ?? []) as Json[];
  if (preAttempts.length < 2) fail('DEMO-2 resume', 'expected second PRE_AUTH attempt');

  // DEMO-3 denials — must produce a real AppealsAgent draft (not SKIPPED / NOT_REQUIRED)
  const d3 = await fullFlow('DEMO-PA-DENY');
  const d3Steps = ((d3.state.result as Json)?.steps ?? []) as Json[];
  if (stepRoute(d3Steps, 'RECONCILIATION') !== 'denials' && !d3Steps.some((s) => s.agent === 'DENIAL_APPEAL')) {
    fail(
      'DEMO-3',
      `expected denials route or DENIAL_APPEAL step, got recon=${stepRoute(d3Steps, 'RECONCILIATION')}`,
    );
  }
  const denialStep = d3Steps.find((s) => s.agent === 'DENIAL_APPEAL');
  if (!denialStep) fail('DEMO-3', 'DENIAL_APPEAL step missing');
  if (denialStep.decision === 'SKIPPED' || denialStep.decision === 'NOT_REQUIRED') {
    fail('DEMO-3', `DENIAL_APPEAL decision=${denialStep.decision} (expected DRAFT/appeal pipeline)`);
  }
  if (denialStep.status === 'failed') {
    fail('DEMO-3', `DENIAL_APPEAL failed: ${String(denialStep.error ?? denialStep.narrative)}`);
  }

  console.log(
    'live-pipeline:e2e OK — readiness, DEMO-1 posted, DEMO-2 doc-gate, DEMO-3 denials (appeal draft)',
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  if (failures.length) console.error(failures.join('\n'));
  process.exit(1);
});
