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

/**
 * API Spec §3.10 operation lifecycle.
 *
 * ── What changed and why ───────────────────────────────────────────────────
 * `QUEUED` was this codebase's own coinage; §3.10 names the accepted-but-not-
 * started phase `PENDING`. Two other modules (`eligibility.presenter.ts`,
 * `live-pipeline-response.mapper.ts`) already emitted `PENDING` from their own
 * local types, so pre-auth was the single outlier — one platform reporting two
 * words for one state, which any client polling `status` has to special-case.
 *
 * `AWAITING_HUMAN` matters more. §3.10 calls it *"a normal resting state, not a
 * stall — it may persist for hours. Clients must not treat it as a timeout."*
 * Pre-auth is the agent that most needs it: WP-69 suspends every drafted
 * outcome on a `waitForTaskToken` gate, and with no phase for that state the
 * operation had to report either `RUNNING` (a client watching for progress that
 * will never come until a person acts) or a terminal phase (a client concluding
 * the work finished when a reviewer has not touched it). Neither is true, and
 * the SOW's whole human-in-the-loop posture is that waiting for a human is the
 * *designed* outcome rather than a fault.
 *
 * `QUEUED` is retained as a deprecated alias so a durable `preauth_operation`
 * row written before the migration still deserialises rather than failing a
 * type guard on read. Nothing emits it.
 */
export type OperationPhase =
  | 'PENDING'
  | 'RUNNING'
  | 'AWAITING_HUMAN'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'CANCELLED'
  /** @deprecated Pre-§3.10 spelling of `PENDING`; accepted on read, never written. */
  | 'QUEUED';

/** Phases from which no further transition occurs. */
export const TERMINAL_OPERATION_PHASES: readonly OperationPhase[] = Object.freeze([
  'SUCCEEDED',
  'FAILED',
  'CANCELLED',
]);

/**
 * Fold a stored phase onto the §3.10 vocabulary. Total — an unrecognised value
 * is returned unchanged rather than coerced, so a phase added upstream is passed
 * through instead of being silently reported as something it is not.
 */
export function normalizeOperationPhase(phase: string): OperationPhase {
  return (phase === 'QUEUED' ? 'PENDING' : phase) as OperationPhase;
}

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
