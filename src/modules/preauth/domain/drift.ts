import {
  AgentMode,
  GRADUATION_THRESHOLDS,
  MIN_GRADUATION_VOLUME,
  narrowest,
  rankOf,
} from '../constants/agent-mode';
import {
  divergenceWeight,
  evaluateGraduation,
  type DivergenceSeverity,
  type GraduationVerdict,
} from './shadow-graduation';

/**
 * Drift detection and automatic demotion — pure functional core.
 *
 * ── The defect this exists to fix ──────────────────────────────────────────
 * `computeRollingAccuracy` folds every case a cell has ever seen into one
 * lifetime average. That is the right statistic for *promotion* — trust should
 * be slow to earn — and precisely the wrong one for *demotion*. The arithmetic:
 * a cell at 500 cases and 97% has ~485 weighted matches; twenty consecutive
 * under-calls (weight 4) subtract ~80 and add 20 cases, landing at ~78% — but a
 * cell does not receive twenty bad cases before anyone notices. Five bad cases
 * move a 500-case average by under one point, which is well inside the noise the
 * Wilson bound is designed to absorb. So an agent that has *started* being wrong
 * keeps Autonomous authority for hundreds of cases, and the graduation ladder
 * only ever ratchets upward.
 *
 * The lifetime figure is kept exactly as it is. What is added is a second,
 * *recent* view, and the rule that authority is the narrower of the two. Trust
 * therefore remains slow to gain and becomes fast to lose, which is the
 * asymmetry the SOW's trust ladder is for.
 *
 * ── Why recomputed from the comparison rows rather than cached ──────────────
 * The window is derived on demand from `shadow_comparison`, not stored on the
 * cell. HLD §7 requires a decision to be re-derivable from its inputs, and
 * authority is the most consequential decision this agent makes: a cached
 * recency figure is a number nobody can check, and `earnedMode` already refuses
 * to trust the cached `mode` column for the same reason. A hand-edited row
 * cannot manufacture a clean recent window because the window is the rows.
 *
 * ── Why demotion is one level with a hold ──────────────────────────────────
 * Dropping straight to Shadow on a single bad window costs weeks of accumulated
 * evidence for what may be noise. Dropping one level with no hold lets a cell
 * sitting on a threshold flip mode on nearly every case, which makes authority
 * unpredictable for callers and unreviewable afterwards. One level, then a
 * refractory period of `MIN_GRADUATION_VOLUME` fresh cases before any promotion
 * is considered again, is the proportionate reading: the agent keeps working at
 * reduced authority and has to re-earn the level it lost on new evidence.
 */

/**
 * How many recent comparisons constitute "recently".
 *
 * 50 rather than a smaller number because the window is scored with the same
 * asymmetric weights as the lifetime figure, where a single under-call costs
 * four errors. At a window of 20 one unsafe case is 20% of the sample and would
 * demote a healthy cell; at 50 it costs ~8 points, which crosses the 96%
 * Autonomous threshold but not the 88% Assist one — an agent that makes one
 * unsafe call loses the right to transmit, and keeps the right to draft. That is
 * the intended proportionality.
 */
export const DRIFT_WINDOW = 50;

/**
 * Below this many recent comparisons, drift is not assessed at all.
 *
 * Not a tuning knob — it is the same principle as `MIN_GRADUATION_VOLUME`
 * applied in the other direction. Demoting on eight observations would make the
 * ladder react to sampling noise, and the failure mode is worse than the one
 * being fixed: an agent demoted at random is an agent whose authority carries no
 * information.
 */
export const MIN_DRIFT_WINDOW = 20;

export interface WindowOutcome {
  readonly matched: boolean;
  readonly severity: DivergenceSeverity;
}

export interface DriftInput {
  /** Lifetime figures as stored on the graduation cell. */
  readonly lifetime: { readonly accuracyPct: number; readonly cases: number };
  /** Most recent comparisons, newest first or last — order is irrelevant to the score. */
  readonly window: readonly WindowOutcome[];
  /** The mode currently persisted on the cell, including any manual hold. */
  readonly storedMode: AgentMode;
  /**
   * `cases` value the cell must reach before promotion is reconsidered. Zero or
   * undefined means no hold is in force.
   */
  readonly holdUntilCases?: number | null;
}

export interface DriftVerdict {
  /** The mode the agent actually holds after drift and hold are applied. */
  readonly mode: AgentMode;
  /** True when the recent window is materially worse than the lifetime record. */
  readonly drifted: boolean;
  /** Set when this verdict lowers authority relative to the stored mode. */
  readonly demotedFrom: AgentMode | null;
  /** New hold target, or null to leave the existing hold untouched. */
  readonly holdUntilCases: number | null;
  /**
   * True while a previous demotion's refractory period is still running. The
   * service must not raise the stored mode while this is set.
   */
  readonly holdActive: boolean;
  readonly lifetimeVerdict: GraduationVerdict;
  /** Null when the window was too small to judge. */
  readonly recentMode: AgentMode | null;
  readonly recentAccuracyPct: number | null;
  readonly reason: string;
}

/**
 * The widest mode a *recent* accuracy figure supports.
 *
 * Deliberately a point estimate against `GRADUATION_THRESHOLDS`, not the Wilson
 * lower bound `evaluateGraduation` uses. The bound penalises small samples so
 * that a cell cannot *earn* authority on thin evidence — correct for promotion,
 * and actively wrong here: at n = 50 a flawless window scores a bound of ~92.9%,
 * so routing the window through it would report every Autonomous cell as drifted
 * on its best possible evidence. Demotion asks a different question — "has the
 * observed rate fallen below the level this authority requires?" — and that is
 * the raw rate, compared against the same thresholds the ladder is defined by.
 * The volume guard for this direction is `MIN_DRIFT_WINDOW`, not the bound.
 */
export function recentModeFor(accuracyPct: number): AgentMode {
  const p = accuracyPct / 100;
  if (p >= GRADUATION_THRESHOLDS[AgentMode.AUTONOMOUS]) return AgentMode.AUTONOMOUS;
  if (p >= GRADUATION_THRESHOLDS[AgentMode.ASSIST]) return AgentMode.ASSIST;
  return AgentMode.SHADOW;
}

/**
 * Weighted accuracy over a window, on the same scale and with the same error
 * costs as the lifetime figure.
 *
 * Sharing `divergenceWeight` is deliberate: two accuracy figures compared
 * against one set of thresholds must be measured the same way, or the comparison
 * between them is meaningless. Clamped at zero per case so a run of unsafe calls
 * cannot drive the total negative and produce an accuracy below 0%.
 */
export function windowedAccuracyPct(window: readonly WindowOutcome[]): number {
  if (window.length === 0) return 0;
  let credit = 0;
  for (const o of window) {
    if (o.matched) {
      credit += 1;
      continue;
    }
    // One case of credit lost, plus the extra weight the error carries, floored
    // so a single unsafe case cannot consume another case's credit.
    credit -= Math.max(0, divergenceWeight(o.severity) - 1);
  }
  const pct = (Math.max(0, credit) / window.length) * 100;
  return Math.round(pct * 100) / 100;
}

/** One step down the ladder; Shadow is the floor. */
export function demoteOneLevel(mode: AgentMode): AgentMode {
  if (mode === AgentMode.AUTONOMOUS) return AgentMode.ASSIST;
  return AgentMode.SHADOW;
}

/**
 * Combine the lifetime record, the recent window and any active hold into the
 * authority the agent actually holds.
 *
 * Total by construction: every path returns a mode, and no path can return one
 * wider than the lifetime evidence supports. That is the invariant worth stating
 * plainly — this function can only ever *reduce* authority relative to
 * `evaluateGraduation`, never grant it.
 */
export function assessDrift(input: DriftInput): DriftVerdict {
  const lifetimeVerdict = evaluateGraduation(input.lifetime);

  /*
    The hold is applied first and independently of the window. Its whole purpose
    is to survive a *good* stretch: a cell demoted yesterday will usually show a
    clean recent window today, and if the window alone decided the mode the
    demotion would be undone by the next few cases — exactly the oscillation the
    hold exists to prevent.
  */
  const holdActive =
    typeof input.holdUntilCases === 'number' &&
    input.holdUntilCases > 0 &&
    input.lifetime.cases < input.holdUntilCases;

  if (input.window.length < MIN_DRIFT_WINDOW) {
    const mode = narrowest(input.storedMode, lifetimeVerdict.mode);
    return {
      mode,
      drifted: false,
      demotedFrom: null,
      holdUntilCases: null,
      holdActive,
      lifetimeVerdict,
      recentMode: null,
      recentAccuracyPct: null,
      reason: holdActive
        ? `${lifetimeVerdict.reason}; promotion held until ${input.holdUntilCases} cases`
        : `${lifetimeVerdict.reason}; recent window too small to assess drift (${input.window.length}/${MIN_DRIFT_WINDOW})`,
    };
  }

  const recentAccuracyPct = windowedAccuracyPct(input.window);
  /*
    Scored on the raw rate against the ladder's own thresholds — see
    `recentModeFor` for why the Wilson bound is not used in this direction. The
    guard against reacting to a thin sample is `MIN_DRIFT_WINDOW` above, which is
    checked before this line is ever reached.
  */
  const recentMode = recentModeFor(recentAccuracyPct);

  const baseline = narrowest(input.storedMode, lifetimeVerdict.mode);
  const drifted = rankOf(recentMode) < rankOf(baseline);

  if (!drifted) {
    /*
      No demotion. The hold is *not* re-applied to the read path here, because
      `baseline` is already capped by `storedMode` — which, after a demotion, IS
      the demoted mode. The hold's job is on the write side: it stops the service
      raising the stored mode back up while the refractory period runs. Encoding
      it in one place rather than two keeps the two from disagreeing.
    */
    return {
      mode: baseline,
      drifted: false,
      demotedFrom: null,
      holdUntilCases: null,
      holdActive,
      lifetimeVerdict,
      recentMode,
      recentAccuracyPct,
      reason: holdActive
        ? `Recent ${recentAccuracyPct}% over ${input.window.length} cases supports ${recentMode}; promotion held until ${input.holdUntilCases} cases`
        : `${lifetimeVerdict.reason}; recent ${recentAccuracyPct}% over ${input.window.length} cases confirms it`,
    };
  }

  /*
    One level, not straight to the recent verdict. A window that has collapsed to
    Shadow-grade takes an Autonomous cell to Assist, and only a second detection
    after the hold expires takes it to Shadow. The agent keeps doing the work it
    can still be trusted with while the evidence accumulates.
  */
  const demoted = demoteOneLevel(baseline);
  return {
    mode: demoted,
    drifted: true,
    demotedFrom: baseline,
    holdUntilCases: input.lifetime.cases + MIN_GRADUATION_VOLUME,
    holdActive: true,
    lifetimeVerdict,
    recentMode,
    recentAccuracyPct,
    reason:
      `Drift detected: recent ${recentAccuracyPct}% over ${input.window.length} cases supports only ` +
      `${recentMode} while lifetime ${input.lifetime.accuracyPct}% over ${input.lifetime.cases} ` +
      `supports ${baseline}. Demoted ${baseline} → ${demoted}; promotion held for ` +
      `${MIN_GRADUATION_VOLUME} further cases.`,
  };
}
