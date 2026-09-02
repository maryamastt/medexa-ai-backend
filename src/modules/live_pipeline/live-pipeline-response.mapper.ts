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
  return {
    operationId: run.operationId,
    status: opStatus,
    statusUrl: `${baseUrl}/demo/status/${run.operationId}/`,
    runStatus: run.status,
    awaitingAction: run.awaitingAction,
    eraArtifact: run.eraArtifact,
    attempts: Object.fromEntries(
      Object.entries(run.attempts).map(([agent, steps]) => [
        agent,
        (steps ?? []).map(stepToApi),
      ]),
    ),
    result: {
      operationRef: run.operationId,
      tenantId: run.tenantId,
      scenario: run.scenario,
      finalStatus: run.finalStatus ?? mapFinalStatus(run.status),
      steps: run.steps.map(stepToApi),
    },
    error: run.error ? { code: 'PIPELINE_ERROR', message: run.error } : undefined,
  };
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
