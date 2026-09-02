import type { RuleEvaluationResult } from '../../infrastructure/rules-engine/rules.evaluator';
import type {
  LiveAgentName,
  LivePipelineStep,
  StepEvidence,
  StepRouting,
} from './live-pipeline.types';

export function rulesFromEvaluation(
  evaluation?: RuleEvaluationResult | { matchedRuleIds?: string[]; reasons?: string[] },
): Array<{ name: string; status: string; details: string }> {
  if (!evaluation) return [];
  const ids = evaluation.matchedRuleIds ?? [];
  const reasons = evaluation.reasons ?? [];
  if (!ids.length && !reasons.length) return [];
  return ids.map((id, idx) => ({
    name: id,
    status: 'MATCHED',
    details: reasons[idx] ?? reasons[0] ?? '',
  }));
}

export function buildPipelineStep(args: {
  agent: LiveAgentName;
  input: Record<string, unknown>;
  output: Record<string, unknown>;
  decision: string;
  narrative: string;
  routing?: StepRouting;
  evidence?: StepEvidence;
  eraArtifact?: Record<string, unknown>;
  intake?: Record<string, unknown>;
  rules?: Array<{ name: string; status: string; details: string }>;
  aiReasoning?: Record<string, unknown>;
  error?: string | null;
  durationMs: number;
  attempt?: number;
}): LivePipelineStep {
  const failed = Boolean(args.error) || String(args.output.status ?? '').toUpperCase() === 'FAILED';
  return {
    agent: args.agent,
    status: failed ? 'failed' : 'succeeded',
    decision: args.decision,
    narrative: args.narrative,
    error: args.error ?? null,
    durationMs: args.durationMs,
    attempt: args.attempt,
    data: {
      input_payload: args.input,
      output_payload: args.output,
      routing: args.routing,
      evidence: args.evidence,
      era_artifact: args.eraArtifact,
      intake: args.intake ?? {},
      rules: args.rules ?? [],
      ai_reasoning: args.aiReasoning ?? {},
    },
  };
}

export function appendAttempt(
  attempts: Partial<Record<LiveAgentName, LivePipelineStep[]>>,
  step: LivePipelineStep,
): Partial<Record<LiveAgentName, LivePipelineStep[]>> {
  const list = [...(attempts[step.agent] ?? []), step];
  return { ...attempts, [step.agent]: list };
}
