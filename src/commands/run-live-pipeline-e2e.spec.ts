import { LivePipelineE2eError, runLivePipelineE2e } from './run-live-pipeline-e2e';

type Json = Record<string, unknown>;

function response(body: Json, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'x-request-id': 'request-safe-1' },
  });
}

function step(agent: string, route: string, decision = 'PASS') {
  return {
    agent,
    status: 'succeeded',
    decision,
    narrative: 'postgresql://user:password@secret.internal/prod',
    error: 'DATABASE_URL=secret',
    data: {
      routing: { takenRoute: route },
      evidence: { agentRunId: `safe-${agent}`, unsafe: 'secret-value' },
    },
  };
}

function fakeSuccessfulApi(): typeof fetch {
  let sequence = 0;
  const runs = new Map<string, string>();
  return jest.fn(async (_input: URL | RequestInfo, init?: RequestInit) => {
    const url = String(_input);
    if (url.endsWith('/demo/live-pipeline/readiness')) {
      return response({
        blockers: [],
        checks: [
          { key: 'live_pipeline_enabled', ok: true, blocker: true },
          { key: 'demo_run_enabled', ok: true, blocker: true },
          { key: 'rules_catalog', ok: true, blocker: true, detail: 'executable=2 versions=2 brvr=3' },
          { key: 'demo_patients', ok: true, blocker: true },
          { key: 'principal_scopes', ok: true, blocker: true },
          { key: 'bedrock', ok: false, blocker: false },
        ],
      });
    }
    if (url.endsWith('/demo/run-live-pipeline/')) {
      const scenario = String((JSON.parse(String(init?.body)) as Json).scenario);
      const operationId = `operation-${++sequence}`;
      runs.set(operationId, scenario);
      return response({
        operationId,
        runStatus: 'AWAITING_ELIGIBILITY_CONFIRM',
        result: { finalStatus: 'running', steps: [step('ELIGIBILITY', 'eligible')] },
      }, 201);
    }
    const operationId = /\/demo\/status\/([^/]+)/.exec(url)?.[1] ?? '';
    const scenario = runs.get(operationId) ?? '';
    if (url.endsWith('/confirm-eligibility/')) {
      const docGate = scenario === 'DEMO-PA-DOC-REQ';
      return response({
        operationId,
        runStatus: docGate ? 'AWAITING_DOC_SATISFACTION' : 'AWAITING_SUBMIT',
        attempts: { PRE_AUTH: [step('PRE_AUTH', docGate ? 'doc_gate' : 'approved')] },
        result: {
          finalStatus: 'running',
          steps: [
            step('ELIGIBILITY', 'eligible'),
            step('PRE_AUTH', docGate ? 'doc_gate' : 'approved'),
            ...(docGate ? [] : [step('CLAIM_SUBMISSION', 'awaiting_submit')]),
          ],
        },
      });
    }
    if (url.endsWith('/satisfy-docs/')) {
      return response({
        operationId,
        runStatus: 'AWAITING_SUBMIT',
        attempts: { PRE_AUTH: [step('PRE_AUTH', 'doc_gate'), step('PRE_AUTH', 'approved')] },
        result: { finalStatus: 'running', steps: [step('PRE_AUTH', 'approved')] },
      });
    }
    if (url.endsWith('/submit-claim/')) {
      const denied = scenario === 'DEMO-PA-DENY';
      return response({
        operationId,
        runStatus: 'COMPLETE',
        result: {
          finalStatus: denied ? 'denials' : 'posted',
          steps: [
            step('RECONCILIATION', denied ? 'denials' : 'posted'),
            step('DENIAL_APPEAL', denied ? 'appeal_draft' : 'cleared', denied ? 'DRAFT' : 'NOT_REQUIRED'),
          ],
        },
      });
    }
    return response({ code: 'NOT_FOUND' }, 404);
  }) as typeof fetch;
}

describe('runLivePipelineE2e', () => {
  it('polls readiness and runs the canonical three-scenario flow with sanitized evidence', async () => {
    const output: string[] = [];
    const report = await runLivePipelineE2e({
      baseUrl: 'https://example.invalid/api/v1',
      fetchImpl: fakeSuccessfulApi(),
      emit: (line) => output.push(line),
      readinessTimeoutMs: 100,
      readinessPollMs: 0,
      sleep: async () => undefined,
    });

    expect(report.readiness).toEqual({
      blockers: [], executable: 2, versions: 2, brvr: 3, modelMode: 'stub',
    });
    expect(report.evidence.some((item) => item.stage === 'DEMO-APPROVE:submit')).toBe(true);
    expect(report.evidence.some((item) => item.stage === 'DEMO-DOC-REQ:satisfy-docs')).toBe(true);
    expect(report.evidence.some((item) => item.stage === 'DEMO-DENY:submit')).toBe(true);
    const logs = output.join('\n');
    expect(logs).toContain('LIVE_PIPELINE_E2E_RESULT={"status":"OK"');
    expect(logs).toContain('request-safe-1');
    expect(logs).not.toContain('postgresql://');
    expect(logs).not.toContain('password');
    expect(logs).not.toContain('DATABASE_URL=secret');
    expect(logs).not.toContain('secret-value');
  });

  it('classifies readiness timeout without printing response bodies', async () => {
    const fetchImpl = jest.fn(async () => response({
      blockers: ['rules_catalog'],
      checks: [{ key: 'rules_catalog', ok: false, blocker: true, detail: 'DATABASE_URL=secret' }],
    })) as unknown as typeof fetch;

    await expect(runLivePipelineE2e({
      baseUrl: 'https://example.invalid/api/v1',
      fetchImpl,
      emit: () => undefined,
      readinessTimeoutMs: 0,
      sleep: async () => undefined,
    })).rejects.toEqual(expect.objectContaining<Partial<LivePipelineE2eError>>({
      code: 'READINESS_BLOCKED',
    }));
  });
});
