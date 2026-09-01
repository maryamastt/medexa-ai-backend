import { RuleStatus } from '../../rules/constants/rule-enums';
import type { DivergenceSeverity } from './shadow-graduation';

/**
 * Divergence-driven rule proposals — pure functional core.
 *
 * ── The gap this closes ────────────────────────────────────────────────────
 * Drift detection made the agent able to notice it had started being wrong and
 * reduce its own authority. That is half a learning loop: the agent gets quieter,
 * but the *knowledge* that produced the wrong answer is never corrected, so the
 * next comparison diverges the same way. Reducing authority without proposing a
 * fix means an agent that degrades monotonically and never recovers.
 *
 * What closes the loop is the observation that a repeated, same-shaped
 * disagreement is not a mistake at all — it is usually a policy the register does
 * not know about. Three under-calls on Daman 74177 is not three bad guesses; it
 * is Daman requiring authorization for 74177 and the register saying otherwise.
 * The right response is a candidate rule, put in front of a human.
 *
 * ── Why a proposal, and never an applied rule ───────────────────────────────
 * Every proposal lands as `status = 'Under review'`. The LLD defines the register
 * as Active | Under review | Retired and specifies that the matcher loads only
 * Active, so a proposal is inert *by construction* rather than by a flag someone
 * must remember to check — there is no code path by which an agent-written row can
 * affect a determination. This is the SOW's human-in-the-loop requirement
 * expressed as a data invariant instead of a policy. An agent may say "I think
 * this is the rule"; only a human may say "this is the rule".
 *
 * ── Why three, and why "same shape" ────────────────────────────────────────
 * A single divergence is usually a clinical judgement call and a proposal per
 * divergence would fill the register with noise until reviewers stopped reading
 * it — a review queue nobody reads is worse than no queue. A *repetition* carries
 * information a one-off does not. Shape is (payer × procedure × direction);
 * direction is included because "the agent released what should have been held"
 * and its mirror imply opposite rules, and averaging them together would propose
 * neither.
 */

/**
 * Same-shape divergences required before a proposal is raised.
 *
 * Three, assessed inside the 50-case drift window, so the count means "three
 * recently" and not "three ever". A pattern that stopped happening months ago
 * ages out rather than being proposed as news.
 */
export const PROPOSAL_MIN_EVIDENCE = 3;

/** Which way the register is wrong, from the agent's point of view. */
export type ProposalDirection = 'UNDER_CALL' | 'OVER_CALL';

export interface DivergenceObservation {
  readonly payer: string;
  readonly procedureCode: string;
  readonly severity: DivergenceSeverity;
  /** Normalised label the human applied; becomes the proposed requirement. */
  readonly humanDecision: string;
}

export interface ProposalCandidate {
  readonly payer: string;
  readonly procedureCode: string;
  readonly direction: ProposalDirection;
  readonly evidenceCount: number;
  /** The requirement the humans actually applied, and so the one to propose. */
  readonly proposedRequirement: string;
  readonly code: string;
  readonly condition: string;
  readonly handling: string;
  readonly provenance: string;
}

/** Group key. Upper-cased so casing differences do not split one pattern in two. */
export function shapeKey(
  payer: string,
  procedureCode: string,
  direction: ProposalDirection,
): string {
  return `${payer.trim().toUpperCase()}|${procedureCode.trim().toUpperCase()}|${direction}`;
}

/**
 * Deterministic rule code for a shape.
 *
 * Determinism is the deduplication mechanism. `rule` is unique on
 * (tenant_id, code), so the fourth divergence of a shape cannot create a second
 * row — it updates the evidence on the first. No "have I already proposed this?"
 * query, and no way for a race between two concurrent comparisons to produce
 * duplicate proposals: the database rejects the second.
 */
export function proposalCode(
  payer: string,
  procedureCode: string,
  direction: ProposalDirection,
): string {
  const clean = (s: string) =>
    s
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'UNKNOWN';
  return `PREAUTH-PROP-${clean(payer)}-${clean(procedureCode)}-${direction === 'UNDER_CALL' ? 'REQ' : 'NOREQ'}`;
}

/**
 * The direction a severity implies, or null when it implies no rule at all.
 *
 * `OTHER` is deliberately excluded. It covers disagreements between two
 * non-release labels — Conditional against ManualVerification, say — where both
 * the agent and the human routed the case to a person. Nothing was released that
 * should have been held, so there is no rule to propose, only a difference in how
 * two cautious answers were phrased.
 */
export function directionOf(severity: DivergenceSeverity): ProposalDirection | null {
  if (severity === 'UNDER_CALL') return 'UNDER_CALL';
  if (severity === 'OVER_CALL') return 'OVER_CALL';
  return null;
}

/**
 * Which shapes in a window have accumulated enough evidence to propose.
 *
 * Pure over the window, so the same 50 rows the drift check already read serve
 * this too — the proposal is derived from exactly the evidence a reviewer can
 * re-read, per HLD §7. Ordered by evidence descending so the strongest pattern is
 * raised first when a batch crosses the threshold together.
 */
export function proposalsFrom(
  window: readonly DivergenceObservation[],
): ProposalCandidate[] {
  const groups = new Map<string, DivergenceObservation[]>();

  for (const o of window) {
    const direction = directionOf(o.severity);
    // An unattributable observation cannot support a rule about a procedure or a
    // payer it does not name.
    if (!direction || !o.payer.trim() || !o.procedureCode.trim()) continue;
    const key = shapeKey(o.payer, o.procedureCode, direction);
    const bucket = groups.get(key);
    if (bucket) bucket.push(o);
    else groups.set(key, [o]);
  }

  const out: ProposalCandidate[] = [];
  for (const [key, bucket] of groups) {
    if (bucket.length < PROPOSAL_MIN_EVIDENCE) continue;
    const direction = key.split('|')[2] as ProposalDirection;
    const first = bucket[0];
    const payer = first.payer.trim();
    const procedureCode = first.procedureCode.trim();

    /*
      The proposed requirement is the label the humans applied, taken as the most
      frequent in the group rather than the first. When reviewers disagreed among
      themselves — some Required, some Conditional — the majority is the honest
      summary, and the minority is still visible in the provenance count.
    */
    const proposedRequirement = mostFrequent(bucket.map((o) => o.humanDecision));

    out.push({
      payer,
      procedureCode,
      direction,
      evidenceCount: bucket.length,
      proposedRequirement,
      code: proposalCode(payer, procedureCode, direction),
      // Empty: the evidence is that the payer's answer differs for this procedure
      // outright, not that it differs under some clinical condition. Inventing a
      // condition the divergences do not support would be a guess dressed as a
      // rule, and a reviewer can add one.
      condition: '',
      handling:
        direction === 'UNDER_CALL'
          ? `Treat ${procedureCode} as ${proposedRequirement} for ${payer}; the agent released it and reviewers held it.`
          : `Treat ${procedureCode} as ${proposedRequirement} for ${payer}; the agent held it and reviewers released it.`,
      provenance:
        `AGENT_PROPOSAL — ${bucket.length} ${direction === 'UNDER_CALL' ? 'under-calls' : 'over-calls'} ` +
        `on ${payer} ${procedureCode} within the last ${window.length} shadow comparisons. ` +
        `Reviewers applied ${proposedRequirement}. Not verified; requires human confirmation against payer policy.`,
    });
  }

  return out.sort((a, b) => b.evidenceCount - a.evidenceCount);
}

function mostFrequent(values: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best = values[0] ?? '';
  let bestCount = 0;
  for (const [v, c] of counts) {
    if (c > bestCount) {
      best = v;
      bestCount = c;
    }
  }
  return best;
}

/**
 * The status every proposal is written with.
 *
 * Exported as a named constant so a test can assert the invariant directly, and
 * so a future change that tried to write `Active` from this module would have to
 * change something a test is watching rather than a string literal buried in a
 * data object.
 */
export const PROPOSAL_STATUS = RuleStatus.UNDER_REVIEW;
