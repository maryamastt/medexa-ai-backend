import { DEMO_RUN_TENANT_ID } from '../modules/demo_run/demo-run.constants';

type Json = Record<string, unknown>;

export type LivePipelineEvidence = {
  stage: string;
  method: string;
  route: string;
  httpStatus: number;
  requestId: string | null;
  operationId: string | null;
  runStatus: string | null;
  awaitingAction: string | null;
  finalStatus: string | null;
  steps: Array<{
    agent: string;
    status: string;
    decision: string;
    route: string | null;
    modelMode: 'bedrock' | 'stub' | 'not_reported';
    evidence: Record<string, string>;
  }>;
};

export type LivePipelineE2eOptions = {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  readinessTimeoutMs?: number;
  readinessPollMs?: number;
  emit?: (line: string) => void;
};

export class LivePipelineE2eError extends Error {
  constructor(readonly code: 'READINESS_BLOCKED' | 'E2E_FAILED', message: string) {
    super(message);
    this.name = 'LivePipelineE2eError';
  }
}

function record(value: unknown): Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Json)
    : {};
}

function textValue(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function summarizeSteps(body: Json): LivePipelineEvidence['steps'] {
  const allowedIds = new Set([
    'agentDecisionId', 'agentRunId', 'submissionId', 'reconciliationId',
    'varianceId', 'denialCaseId', 'appealId',
  ]);
  const rawSteps = Array.isArray(record(body.result).steps) ? record(body.result).steps : [];
  return (rawSteps as unknown[]).map((item) => {
    const step = record(item);
    const data = record(step.data);
    const toolSteps = Array.isArray(record(data.output_payload).steps)
      ? (record(data.output_payload).steps as unknown[]).map(record)
      : [];
    const modelDetail = toolSteps
      .map((toolStep) => textValue(toolStep.detail))
      .find((detail) => detail === 'stub' || detail === 'bedrock');
    const evidence = Object.fromEntries(
      Object.entries(record(data.evidence))
        .filter(([key, value]) => allowedIds.has(key) && typeof value === 'string')
        .map(([key, value]) => [key, String(value)]),
    );
    return {
      agent: textValue(step.agent) ?? 'UNKNOWN',
      status: textValue(step.status) ?? 'UNKNOWN',
      decision: textValue(step.decision) ?? 'UNKNOWN',
      route: textValue(record(data.routing).takenRoute),
      modelMode: modelDetail === 'stub' || modelDetail === 'bedrock'
        ? modelDetail
        : 'not_reported',
      evidence,
    };
  });
}

function safeHttpError(stage: string, status: number, body: Json): Error {
  const code = textValue(body.code) ?? textValue(record(body.error).code) ?? 'HTTP_ERROR';
  return new Error(`${stage} failed with HTTP ${status} (${code})`);
}

function parseRulesCounts(body: Json): { executable: number; versions: number; brvr: number } {
  const checks = Array.isArray(body.checks) ? body.checks.map(record) : [];
  const detail = textValue(checks.find((check) => check.key === 'rules_catalog')?.detail) ?? '';
  const match = /executable=(\d+)\s+versions=(\d+)\s+brvr=(\d+)/.exec(detail);
  return {
    executable: Number(match?.[1] ?? 0),
    versions: Number(match?.[2] ?? 0),
    brvr: Number(match?.[3] ?? 0),
  };
}

function stepRoute(body: Json, agent: string): string | undefined {
  return summarizeSteps(body).find((step) => step.agent === agent)?.route ?? undefined;
}

export async function runLivePipelineE2e(options: LivePipelineE2eOptions = {}) {
  const base = (options.baseUrl ?? process.env.LIVE_PIPELINE_E2E_BASE_URL ??
    'http://127.0.0.1:8000/api/v1').replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const timeoutMs = options.readinessTimeoutMs ?? 5 * 60_000;
  const pollMs = options.readinessPollMs ?? 5_000;
  const emit = options.emit ?? console.log;
  const evidence: LivePipelineEvidence[] = [];
  const qaKey = process.env.LIVE_PIPELINE_E2E_QA_API_KEY;
  const bearer = process.env.LIVE_PIPELINE_E2E_BEARER_TOKEN;
  const headers = (): Record<string, string> => ({
    'content-type': 'application/json',
    'x-tenant-id': DEMO_RUN_TENANT_ID,
    'x-user-sub': process.env.LIVE_PIPELINE_E2E_USER_SUB ?? 'eligibility-qa-reviewer',
    ...(qaKey ? { 'x-medexa-eligibility-qa-key': qaKey } : {}),
    ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
  });

  const call = async (stage: string, method: string, route: string, body?: unknown) => {
    const response = await fetchImpl(`${base}${route}`, {
      method,
      headers: headers(),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json: Json = {};
    try {
      json = record(await response.json());
    } catch {
      json = {};
    }
    const result = record(json.result);
    const entry: LivePipelineEvidence = {
      stage,
      method,
      route: route.replace(/\/demo\/status\/[^/]+/, '/demo/status/:operationId'),
      httpStatus: response.status,
      requestId: response.headers.get('x-request-id') ?? response.headers.get('x-correlation-id'),
      operationId: textValue(json.operationId),
      runStatus: textValue(json.runStatus),
      awaitingAction: textValue(json.awaitingAction),
      finalStatus: textValue(result.finalStatus),
      steps: summarizeSteps(json),
    };
    evidence.push(entry);
    emit(`E2E_EVIDENCE=${JSON.stringify(entry)}`);
    return { status: response.status, json };
  };

  const deadline = Date.now() + timeoutMs;
  let readinessAttempts = 0;
  let readinessState = {
    blockers: [] as string[], executable: 0, versions: 0, brvr: 0,
    modelMode: 'not_reported' as 'bedrock' | 'stub' | 'not_reported',
  };
  while (true) {
    readinessAttempts += 1;
    const response = await call('readiness', 'GET', '/demo/live-pipeline/readiness');
    if (response.status !== 200) {
      throw new LivePipelineE2eError(
        'READINESS_BLOCKED',
        safeHttpError('READINESS_BLOCKED', response.status, response.json).message,
      );
    }
    const blockers = Array.isArray(response.json.blockers)
      ? response.json.blockers.filter((item): item is string => typeof item === 'string')
      : [];
    const counts = parseRulesCounts(response.json);
    const checks = Array.isArray(response.json.checks) ? response.json.checks.map(record) : [];
    const bedrock = checks.find((check) => check.key === 'bedrock');
    readinessState = {
      blockers,
      ...counts,
      modelMode: bedrock ? (bedrock.ok === true ? 'bedrock' : 'stub') : 'not_reported',
    };
    const requiredChecks = [
      'live_pipeline_enabled', 'demo_run_enabled', 'rules_catalog',
      'demo_patients', 'principal_scopes',
    ];
    const checksPass = requiredChecks.every((key) =>
      checks.some((check) => check.key === key && check.ok === true),
    );
    if (blockers.length === 0 && checksPass && counts.executable >= 2 &&
        counts.versions >= 2 && counts.brvr >= 3) break;
    if (Date.now() >= deadline) {
      throw new LivePipelineE2eError('READINESS_BLOCKED', 'Readiness deadline exceeded');
    }
    await sleep(pollMs);
  }

  const fullFlow = async (
    scenario: string,
    opts: { satisfyDocs?: boolean; stopBeforeSubmit?: boolean; stopAfterSatisfy?: boolean } = {},
  ) => {
    const label = scenario.replace('DEMO-PA-', 'DEMO-');
    const start = await call(`${label}:start`, 'POST', '/demo/run-live-pipeline/', { scenario });
    if (![200, 201].includes(start.status)) throw safeHttpError(`${label}:start`, start.status, start.json);
    const operationId = textValue(start.json.operationId);
    if (!operationId) throw new Error(`${label}:start missing operation ID`);
    const confirm = await call(`${label}:confirm`, 'POST',
      `/demo/status/${operationId}/confirm-eligibility/`);
    if (confirm.status >= 400) throw safeHttpError(`${label}:confirm`, confirm.status, confirm.json);
    let state = confirm.json;
    if (opts.satisfyDocs) {
      const docs = await call(`${label}:satisfy-docs`, 'POST',
        `/demo/status/${operationId}/satisfy-docs/`);
      if (docs.status >= 400) throw safeHttpError(`${label}:satisfy-docs`, docs.status, docs.json);
      state = docs.json;
      if (opts.stopAfterSatisfy) return state;
    }
    if (opts.stopBeforeSubmit) return state;
    const submit = await call(`${label}:submit`, 'POST',
      `/demo/status/${operationId}/submit-claim/`);
    if (submit.status >= 400) throw safeHttpError(`${label}:submit`, submit.status, submit.json);
    return submit.json;
  };

  const demo1 = await fullFlow('DEMO-PA-APPROVE');
  if (stepRoute(demo1, 'RECONCILIATION') !== 'posted') {
    throw new Error('DEMO-1 expected reconciliation route posted');
  }
  const demo2Stall = await fullFlow('DEMO-PA-DOC-REQ', { stopBeforeSubmit: true });
  if (demo2Stall.runStatus !== 'AWAITING_DOC_SATISFACTION' ||
      stepRoute(demo2Stall, 'PRE_AUTH') !== 'doc_gate') {
    throw new Error('DEMO-2 expected document gate');
  }
  if (summarizeSteps(demo2Stall).some((step) => step.agent === 'CLAIM_SUBMISSION')) {
    throw new Error('DEMO-2 claim submission ran before documents were satisfied');
  }
  const demo2Resume = await fullFlow('DEMO-PA-DOC-REQ', {
    satisfyDocs: true, stopAfterSatisfy: true,
  });
  if (demo2Resume.runStatus !== 'AWAITING_SUBMIT') {
    throw new Error('DEMO-2 expected submit gate after documents');
  }
  const attempts = record(demo2Resume.attempts);
  if (!Array.isArray(attempts.PRE_AUTH) || attempts.PRE_AUTH.length < 2) {
    throw new Error('DEMO-2 expected a second preauth attempt');
  }
  const demo3 = await fullFlow('DEMO-PA-DENY');
  const denial = summarizeSteps(demo3).find((step) => step.agent === 'DENIAL_APPEAL');
  if ((stepRoute(demo3, 'RECONCILIATION') !== 'denials' && !denial) || !denial ||
      denial.status === 'failed' || ['SKIPPED', 'NOT_REQUIRED'].includes(denial.decision)) {
    throw new Error('DEMO-3 expected a persisted appeal draft');
  }

  emit(`LIVE_PIPELINE_E2E_RESULT=${JSON.stringify({
    status: 'OK', ...readinessState, readinessAttempts,
  })}`);
  return { readinessAttempts, readiness: readinessState, evidence };
}
