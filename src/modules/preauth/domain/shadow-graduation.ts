import {
  AgentMode,
  GRADUATION_THRESHOLDS,
  MIN_GRADUATION_VOLUME,
} from '../constants/agent-mode';

/**
 * WP-66 trust graduation — pure functional core. Mode transitions are
 * statistical, never LLM-decided.
 *
 * ── What was wrong (finding H21) ───────────────────────────────────────────
 * This file declared its own `type AgentMode = 'SHADOW' | 'ASSIST' |
 * 'AUTONOMOUS'` and its own `GRADUATION_THRESHOLDS` of 90/95 percent, while
 * `constants/agent-mode.ts` declared an `enum AgentMode` with values
 * `'Shadow' | 'Assist' | 'Autonomous'` and the HLD's 88/96 percent. Two
 * vocabularies for one concept, disagreeing on both the spelling and the
 * numbers: a string written by this module could never be compared to the enum
 * the DTO validates against, and whichever module a reader happened to open
 * told them a different graduation policy. There is now exactly one of each,
 * and it is the constants module — the enum is what crosses the wire.
 *
 * ── Why a Wilson lower bound rather than the raw proportion ────────────────
 * The old rule was `accuracy >= 90 && cases >= 50`. A point estimate is the
 * wrong statistic for a *promotion* decision, because it is symmetric in a
 * situation that is not: promoting on 50 cases at exactly 90% treats a cell
 * that could plausibly be a 78% agent as though it were proven. The Wilson
 * score interval's lower bound answers the question actually being asked —
 * "what is the worst true accuracy consistent with what we have observed?" —
 * and it is the standard choice for a binomial proportion at small n because,
 * unlike the normal (Wald) interval, it stays inside [0,1] and does not
 * degenerate when the observed proportion approaches 1. The consequence that
 * matters operationally: a cell must keep being right *and* accumulate volume,
 * because the bound rises toward the point estimate only as n grows.
 *
 * ── Why divergences are weighted ───────────────────────────────────────────
 * Not all mistakes cost the same. If the agent says NOT_REQUIRED and the human
 * says AUTH_REQUIRED, the order proceeds without authorization and the claim is
 * denied after the service is delivered — clinical and financial harm that
 * lands on the patient. The mirror error (the agent asks for authorization that
 * was not needed) costs a reviewer a few minutes. Averaging those two into one
 * "accuracy" figure is what lets an agent graduate on the strength of its safe
 * mistakes. `UNSAFE_DIVERGENCE_WEIGHT` makes an under-call count as several
 * errors, so the trust ladder is calibrated to the asymmetric cost rather than
 * to raw agreement.
 */

export { AgentMode } from '../constants/agent-mode';

const DECISION_ALIASES: Record<string, string> = {
  REQUIRED: 'AUTH_REQUIRED',
  AUTH_REQUIRED: 'AUTH_REQUIRED',
  NOT_REQUIRED: 'NOT_REQUIRED',
  CONDITIONAL: 'CONDITIONAL',
  UNABLE_TO_DETERMINE: 'UNABLE_TO_DETERMINE',
  MANUAL_VERIFICATION: 'MANUAL_VERIFICATION',
};

export function normalizeDecisionLabel(raw: string): string {
  const normalized = raw
    .trim()
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .replace(/[\s-]+/g, '_')
    .toUpperCase();
  return DECISION_ALIASES[normalized] ?? normalized;
}

export function isShadowDivergence(humanDecision: string, agentDecision: string): boolean {
  return (
    normalizeDecisionLabel(humanDecision) !== normalizeDecisionLabel(agentDecision)
  );
}

/**
 * How much heavier an under-call is than an over-call.
 *
 * Four rather than a larger number because the weight enters a rolling
 * proportion: at 4, a single under-call inside a 50-case window costs ~8
 * points of measured accuracy, which is enough to drop a marginal cell out of
 * ASSIST without making one bad case permanently disqualifying.
 */
export const UNSAFE_DIVERGENCE_WEIGHT = 4;

export type DivergenceSeverity = 'NONE' | 'OVER_CALL' | 'UNDER_CALL' | 'OTHER';

/**
 * Classify a disagreement by which direction it errs in.
 *
 * "Under-call" is specifically the agent releasing an order the human would
 * have held: agent NOT_REQUIRED against a human who wanted authorization. The
 * uncertain labels (`CONDITIONAL`, `UNABLE_TO_DETERMINE`, `MANUAL_VERIFICATION`)
 * are not under-calls in either direction — they route to a human, which is the
 * blocked-by-default outcome the SOW asks for.
 */
export function classifyDivergence(
  humanDecision: string,
  agentDecision: string,
): DivergenceSeverity {
  const human = normalizeDecisionLabel(humanDecision);
  const agent = normalizeDecisionLabel(agentDecision);
  if (human === agent) return 'NONE';
  if (agent === 'NOT_REQUIRED' && human !== 'NOT_REQUIRED') return 'UNDER_CALL';
  if (human === 'NOT_REQUIRED' && agent !== 'NOT_REQUIRED') return 'OVER_CALL';
  return 'OTHER';
}

/** Error cost in units of "one ordinary mistake". */
export function divergenceWeight(severity: DivergenceSeverity): number {
  return severity === 'UNDER_CALL' ? UNSAFE_DIVERGENCE_WEIGHT : 1;
}

/**
 * Rolling accuracy over a weighted error count.
 *
 * Reconstructs the prior weighted-match total from the stored pair
 * (`priorCases`, `priorAccuracyPct`) so no schema change is needed: accuracy is
 * a sufficient statistic for the running total once cases are known. `matched`
 * contributes a full case; a divergence contributes `1 - weight/…` clamped at
 * zero, so an unsafe case can cost at most the whole case plus the extra weight
 * it carries.
 */
export function computeRollingAccuracy(
  priorCases: number,
  priorAccuracyPct: number,
  matched: boolean,
  severity: DivergenceSeverity = matched ? 'NONE' : 'OTHER',
): number {
  const weight = matched ? 0 : divergenceWeight(severity);
  if (priorCases <= 0) {
    return matched ? 100 : 0;
  }
  const priorMatches = (priorAccuracyPct / 100) * priorCases;
  const credit = Math.max(0, 1 - weight);
  const nextMatches = Math.max(0, priorMatches + credit - Math.max(0, weight - 1));
  return round2((nextMatches / (priorCases + 1)) * 100);
}

/**
 * Lower bound of the Wilson score interval for a binomial proportion.
 *
 * `z = 1.96` is the two-sided 95% normal quantile; using it one-sided makes the
 * bound a conservative ~97.5% one-tailed guarantee, which is the direction we
 * want to err in for a promotion. Returns 0 for an empty sample rather than
 * NaN — no observations is no evidence, not perfect evidence.
 */
export function wilsonLowerBound(successes: number, n: number, z = 1.96): number {
  if (n <= 0) return 0;
  const p = Math.min(1, Math.max(0, successes / n));
  const z2 = z * z;
  const denominator = 1 + z2 / n;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n);
  return Math.min(1, Math.max(0, (centre - margin) / denominator));
}

export interface GraduationEvidence {
  /** Weighted accuracy as a percentage, as stored on the graduation cell. */
  accuracyPct: number;
  /** Number of shadow comparisons observed for this (agent, payer) cell. */
  cases: number;
}

export interface GraduationVerdict {
  mode: AgentMode;
  /** The statistic the decision was actually made on, as a proportion. */
  lowerBound: number;
  /** Why this mode and not the next one up — surfaced to operators verbatim. */
  reason: string;
}

/**
 * Decide the earned mode for one (agent, payer) cell.
 *
 * Deliberately total and deliberately monotone: every input yields a mode, and
 * a cell can never reach AUTONOMOUS without first satisfying ASSIST, because
 * the thresholds are ordered and the same bound is compared against both.
 */
export function evaluateGraduation(evidence: GraduationEvidence): GraduationVerdict {
  const cases = Math.max(0, Math.floor(evidence.cases));
  if (cases < MIN_GRADUATION_VOLUME) {
    return {
      mode: AgentMode.SHADOW,
      lowerBound: 0,
      reason: `Insufficient volume: ${cases}/${MIN_GRADUATION_VOLUME} cases observed`,
    };
  }
  const successes = (Math.min(100, Math.max(0, evidence.accuracyPct)) / 100) * cases;
  const lowerBound = wilsonLowerBound(successes, cases);

  if (lowerBound >= GRADUATION_THRESHOLDS[AgentMode.AUTONOMOUS]) {
    return {
      mode: AgentMode.AUTONOMOUS,
      lowerBound,
      reason: `Wilson lower bound ${pct(lowerBound)} ≥ ${pct(
        GRADUATION_THRESHOLDS[AgentMode.AUTONOMOUS],
      )} over ${cases} cases`,
    };
  }
  if (lowerBound >= GRADUATION_THRESHOLDS[AgentMode.ASSIST]) {
    return {
      mode: AgentMode.ASSIST,
      lowerBound,
      reason: `Wilson lower bound ${pct(lowerBound)} ≥ ${pct(
        GRADUATION_THRESHOLDS[AgentMode.ASSIST],
      )} but below ${pct(GRADUATION_THRESHOLDS[AgentMode.AUTONOMOUS])} over ${cases} cases`,
    };
  }
  return {
    mode: AgentMode.SHADOW,
    lowerBound,
    reason: `Wilson lower bound ${pct(lowerBound)} below ${pct(
      GRADUATION_THRESHOLDS[AgentMode.ASSIST],
    )} over ${cases} cases`,
  };
}

/** Convenience wrapper kept for call sites that only need the mode. */
export function resolveGraduationMode(accuracyPct: number, cases: number): AgentMode {
  return evaluateGraduation({ accuracyPct, cases }).mode;
}

/**
 * Read a persisted mode string back into the enum.
 *
 * Tolerant of the legacy uppercase spellings this module used to write
 * (`'SHADOW'`), because rows already exist with them. Anything unrecognised
 * degrades to SHADOW: an unparseable trust level must not be read as trust.
 */
export function parseAgentMode(raw: string | null | undefined): AgentMode {
  switch (String(raw ?? '').trim().toUpperCase()) {
    case 'AUTONOMOUS':
      return AgentMode.AUTONOMOUS;
    case 'ASSIST':
      return AgentMode.ASSIST;
    default:
      return AgentMode.SHADOW;
  }
}

export function agentDecisionFromRequirement(requirement: string): string {
  const map: Record<string, string> = {
    Required: 'AUTH_REQUIRED',
    AUTH_REQUIRED: 'AUTH_REQUIRED',
    NotRequired: 'NOT_REQUIRED',
    NOT_REQUIRED: 'NOT_REQUIRED',
    Conditional: 'CONDITIONAL',
    UnableToDetermine: 'UNABLE_TO_DETERMINE',
    ManualVerification: 'MANUAL_VERIFICATION',
  };
  return map[requirement] ?? normalizeDecisionLabel(requirement);
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function pct(proportion: number): string {
  return `${round2(proportion * 100)}%`;
}
