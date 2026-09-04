import type { LivePipelineRun, LivePipelineStep } from './live-pipeline.types';

export type ApiAgentStep = {
  agent: string;
  status: 'succeeded' | 'failed' | 'divergence';
  decision: string;
  narrative: string;
  error: string | null;
  durationMs?: number;
  data: Record<string, unknown>;
};

export function stepToApi(step: LivePipelineStep): ApiAgentStep {
  return {
    agent: step.agent,
    status: step.status === 'divergence' ? 'divergence' : step.status,
    decision: step.decision,
    narrative: step.narrative,
    error: step.error,
    durationMs: step.durationMs,
    data: {
      ...step.data,
      durationMs: step.durationMs,
      attempt: step.attempt,
    },
  };
}

export function runToStatusResponse(run: LivePipelineRun, baseUrl: string) {
  const opStatus = mapOperationStatus(run.status);
  const steps = ensureDenialStep(run);
  return {
    operationId: run.operationId,
    status: opStatus,
    statusUrl: `${baseUrl}/demo/status/${run.operationId}/`,
    runStatus: run.status,
    awaitingAction: run.awaitingAction,
    eraArtifact: run.eraArtifact,
    attempts: Object.fromEntries(
      Object.entries(run.attempts).map(([agent, agentSteps]) => [
        agent,
        (agentSteps ?? []).map(stepToApi),
      ]),
    ),
    result: {
      operationRef: run.operationId,
      tenantId: run.tenantId,
      scenario: run.scenario,
      finalStatus: run.finalStatus ?? mapFinalStatus(run.status),
      steps: steps.map(stepToApi),
    },
    error: run.error ? { code: 'PIPELINE_ERROR', message: run.error } : undefined,
  };
}

/** Guarantee agent 5 appears whenever recon finished (posted / denials / investigate). */
function ensureDenialStep(run: LivePipelineRun): LivePipelineStep[] {
  const steps = [...run.steps];
  if (steps.some((s) => s.agent === 'DENIAL_APPEAL')) return steps;
  if (!steps.some((s) => s.agent === 'RECONCILIATION')) return steps;

  const final = run.finalStatus ?? '';
  if (final === 'denials') {
    steps.push({
      agent: 'DENIAL_APPEAL',
      status: 'failed',
      decision: 'SKIPPED',
      narrative: 'Denial case could not be materialized for appeals.',
      error: 'DenialCase missing after recon routed to denials',
      durationMs: 0,
      data: {
        input_payload: {},
        output_payload: {},
        intake: {},
        rules: [],
        ai_reasoning: {},
      },
    });
  } else if (final === 'investigate') {
    steps.push({
      agent: 'DENIAL_APPEAL',
      status: 'succeeded',
      decision: 'BLOCKED',
      narrative: 'Reconciliation left investigation open — denial deferred.',
      error: null,
      durationMs: 0,
      data: {
        input_payload: {},
        output_payload: {},
        intake: {},
        rules: [],
        ai_reasoning: {},
      },
    });
  } else if (
    run.status === 'COMPLETE' ||
    final === 'posted' ||
    final === 'complete' ||
    final === 'succeeded'
  ) {
    steps.push({
      agent: 'DENIAL_APPEAL',
      status: 'succeeded',
      decision: 'NOT_REQUIRED',
      narrative: 'Remittance paid or reconciled without actionable denial. No appeal required.',
      error: null,
      durationMs: 0,
      data: {
        input_payload: {},
        output_payload: { status: 'CLEARED' },
        intake: {},
        rules: [],
        ai_reasoning: {},
      },
    });
  }
  if (steps.length > run.steps.length) {
    run.steps = steps;
  }
  return steps;
}

function mapOperationStatus(
  status: LivePipelineRun['status'],
): 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' {
  if (status === 'COMPLETE') return 'SUCCEEDED';
  if (status === 'FAILED' || status === 'HALTED_PREAUTH' || status === 'HALTED_SCRUB') {
    return 'FAILED';
  }
  return 'RUNNING';
}

function mapFinalStatus(status: LivePipelineRun['status']): string {
  if (status === 'COMPLETE') return 'succeeded';
  if (status === 'FAILED') return 'failed';
  if (status === 'AWAITING_INVESTIGATION') return 'investigate';
  if (status === 'HALTED_PREAUTH') return 'preauth_blocked';
  if (status === 'HALTED_SCRUB') return 'scrub_blocked';
  return 'running';
}
