/**
 * Shared API objects (Medexa API Spec Ch.4) — typed contracts between agents/modules.
 *
 * Industry pattern: ports-and-adapters. Agents exchange FHIR resources + these DTOs
 * + domain events. We do NOT invent a private JSON bus between Nest modules.
 */

export type RecommendationAction =
  | 'APPROVE'
  | 'DENY'
  | 'REQUEST_INFO'
  | 'ESCALATE'
  | 'PROCEED'
  | 'HOLD';

/** API Spec §4.x — agent advice; never the final clinical/financial decision alone. */
export interface AgentRecommendation {
  agentId: string;
  action: RecommendationAction;
  confidence: number;
  rationale: string;
  citations: RuleCitation[];
  /** Opaque bag for UI — keep FHIR/ids in typed fields when possible. */
  supportingFacts?: Record<string, unknown>;
}

export type OperationPhase =
  | 'QUEUED'
  | 'RUNNING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELLED';

/** Long-running agent / workflow status (eligibility, preauth, claim submit). */
export interface OperationStatus {
  operationId: string;
  phase: OperationPhase;
  percentComplete?: number;
  message?: string;
  errorCode?: string;
  startedAt: string;
  updatedAt: string;
  completedAt?: string;
}

/** Pointer into Group K / BRVR / regulatory registers — explainability spine. */
export interface RuleCitation {
  ruleId: string;
  source: 'MEDEXA' | 'LEARNED' | 'BRVR' | 'REGULATORY' | 'INPATIENT';
  code?: string;
  version?: number;
  rulesetVersion?: string;
  outcome?: 'Pass' | 'Fail' | 'Warning';
  reasonCode?: string;
  text?: string;
}

export function toRuleCitation(input: {
  ruleId: string;
  source: string;
  code?: string;
  version?: number;
  rulesetVersion?: string;
  outcome?: string;
  reasonCode?: string;
  text?: string;
}): RuleCitation {
  const source = normalizeCitationSource(input.source);
  return {
    ruleId: input.ruleId,
    source,
    code: input.code,
    version: input.version,
    rulesetVersion: input.rulesetVersion,
    outcome: input.outcome as RuleCitation['outcome'],
    reasonCode: input.reasonCode,
    text: input.text,
  };
}

function normalizeCitationSource(source: string): RuleCitation['source'] {
  const upper = source.toUpperCase();
  if (upper === 'LEARNED' || source === 'Learned') return 'LEARNED';
  if (upper === 'BRVR') return 'BRVR';
  if (upper === 'REGULATORY') return 'REGULATORY';
  if (upper === 'INPATIENT') return 'INPATIENT';
  return 'MEDEXA';
}
