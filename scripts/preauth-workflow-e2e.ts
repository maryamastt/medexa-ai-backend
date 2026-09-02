/**
 * Pre-auth workflow E2E harness (Phase 7).
 *
 * Exercises canonical Nest routes for seeded CLM-PA-A–F orders:
 *   requirement → assess → poll operation → history → draft ClaimResponse
 *
 * Run (server must be up):
 *   npm run seed:demo-run
 *   npm run seed:preauth-demo
 *   npm run start:dev
 *   npm run preauth:e2e
 */
import 'dotenv/config';
import { DEMO_RUN_TENANT_ID } from '../src/modules/demo_run/demo-run.constants';

const BASE = (
  process.env.PREAUTH_E2E_BASE_URL ??
  process.env.DEMO_E2E_BASE_URL ??
  'http://127.0.0.1:8000/api/v1'
).replace(/\/+$/, '');

const TENANT = DEMO_RUN_TENANT_ID;
const USER_SUB = process.env.PREAUTH_E2E_USER_SUB ?? 'local-dev';

const ORDERS = {
  A: 'c3a749a1-41dc-456e-a8d9-134f0a958a1b',
  B: '8a14ffa7-6c9c-4ff8-8fcf-e827206369b5',
  C: 'eeef8012-8e74-4949-9dff-8f113ec5e9b7',
  D: 'f3a749a1-41dc-456e-a8d9-134f0a958a1d',
  E: 'f8a14ffa7-6c9c-4ff8-8fcf-e827206369e5',
  F: 'feef8012-8e74-4949-9dff-8f113ec5e9b7f',
} as const;

const failures: string[] = [];

function headers(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'content-type': 'application/json',
    accept: 'application/json',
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
    headers: headers(),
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

function assertStatus(
  step: string,
  status: number,
  expected: number | number[],
  json: unknown,
): void {
  const ok = Array.isArray(expected) ? expected.includes(status) : status === expected;
  if (!ok) fail(step, `HTTP ${status} — ${JSON.stringify(json).slice(0, 500)}`);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

async function assessOrder(orderId: string): Promise<string> {
  const assess = await api('POST', `/preauth/orders/${orderId}/assess`, {});
  assertStatus('assess', assess.status, 202, assess.json);
  const body = assess.json as { operationId?: string; status?: string; phase?: string };
  if (!body.operationId) fail('assess', 'missing operationId');

  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (attempt > 0) await sleep(250);
    const op = await api('GET', `/preauth/operations/${body.operationId}`);
    assertStatus('operation poll', op.status, 200, op.json);
    const polled = op.json as {
      status?: string;
      phase?: string;
      result?: { orderId?: string };
    };
    const status = polled.status ?? polled.phase ?? body.status ?? body.phase;
    if (status === 'SUCCEEDED') {
      if (polled.result?.orderId && polled.result.orderId !== orderId) {
        fail('operation poll', 'result orderId mismatch');
      }
      return body.operationId;
    }
    if (status === 'FAILED') {
      fail('operation poll', 'assess operation failed');
    }
  }
  fail('operation poll', 'timeout waiting for SUCCEEDED');
}

async function scenario(key: keyof typeof ORDERS, expectedRequirement: string): Promise<void> {
  const orderId = ORDERS[key];
  const req = await api('GET', `/preauth/orders/${orderId}/requirement`);
  assertStatus(`${key} requirement`, req.status, 200, req.json);
  const requirement = (req.json as { requirement?: string }).requirement;
  if (requirement !== expectedRequirement) {
    fail(`${key} requirement`, `expected ${expectedRequirement}, got ${requirement}`);
  }

  await assessOrder(orderId);

  const history = await api('GET', `/preauth/orders/${orderId}/history`);
  assertStatus(`${key} history`, history.status, 200, history.json);
  const events = (history.json as { events?: unknown[] }).events;
  if (!Array.isArray(events) || events.length < 1) {
    fail(`${key} history`, 'expected at least one history event after assess');
  }

  const draft = await api('GET', `/preauth/orders/${orderId}/response`);
  assertStatus(`${key} claimResponse draft`, draft.status, 200, draft.json);
  const claimResponse = (draft.json as { claimResponse?: { resourceType?: string } }).claimResponse;
  if (claimResponse?.resourceType !== 'ClaimResponse') {
    fail(`${key} claimResponse draft`, 'expected FHIR ClaimResponse');
  }

  const review = await api('GET', `/preauth/orders/${orderId}/review`);
  assertStatus(`${key} review state`, review.status, 200, review.json);
  const sla = (review.json as { sla?: { breached?: boolean } }).sla;
  if (sla && typeof sla.breached !== 'boolean') {
    fail(`${key} review sla`, 'sla.breached missing');
  }
}

async function main(): Promise<void> {
  const status = await api('GET', '/preauth/status');
  assertStatus('status', status.status, 200, status.json);

  const queue = await api('GET', '/preauth/queue?includeNeedsAssess=1');
  assertStatus('queue', queue.status, 200, queue.json);
  const items = (queue.json as { items?: unknown[] }).items;
  if (!Array.isArray(items)) fail('queue', 'items must be an array');

  await scenario('A', 'Required');
  await scenario('B', 'NotRequired');
  await scenario('C', 'UnableToDetermine');
  await scenario('D', 'Required');
  await scenario('E', 'Required');
  await scenario('F', 'Conditional');

  const agent = await api('POST', '/preauth/agent/run', {
    serviceOrderId: ORDERS.A,
    payer: 'DAMAN',
    dryRun: true,
  });
  assertStatus('agent dryRun', agent.status, [200, 201], agent.json);

  const shadow = await api('POST', '/preauth/shadow/replay?limit=5');
  assertStatus('shadow replay', shadow.status, [200, 201], shadow.json);

  // eslint-disable-next-line no-console
  console.log('preauth-workflow-e2e: PASS', {
    base: BASE,
    tenant: TENANT,
    orders: ORDERS,
  });
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('preauth-workflow-e2e: FAIL');
  for (const f of failures) console.error(' -', f);
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
