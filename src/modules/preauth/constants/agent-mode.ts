/**
 * Agent trust ladder (SOW — trust graduation per agent × payer).
 *
 * SHADOW     → observes and records; proposes nothing to a payer.
 * ASSIST     → drafts and packages; a human submits. Graduates at ≥88%.
 * AUTONOMOUS → may submit once a human approval exists. Graduates at ≥96%.
 */
export enum AgentMode {
  SHADOW = 'Shadow',
  ASSIST = 'Assist',
  AUTONOMOUS = 'Autonomous',
}

/** Ordering is meaningful: authority is monotone in this index. */
const RANK: Readonly<Record<AgentMode, number>> = Object.freeze({
  [AgentMode.SHADOW]: 0,
  [AgentMode.ASSIST]: 1,
  [AgentMode.AUTONOMOUS]: 2,
});

export function rankOf(mode: AgentMode): number {
  return RANK[mode];
}

/**
 * The narrower of two modes.
 *
 * Used to combine *earned* trust with a *requested* ceiling. Because this
 * returns the minimum, a caller can only ever reduce the agent's authority —
 * asking for AUTONOMOUS when the agent has earned SHADOW yields SHADOW. That
 * asymmetry is the point: it is what stops finding H26's coerced
 * `mode` string from being an authority grant.
 */
export function narrowest(a: AgentMode, b: AgentMode): AgentMode {
  return RANK[a] <= RANK[b] ? a : b;
}

/** Graduation thresholds from the SOW, expressed as a lower confidence bound. */
export const GRADUATION_THRESHOLDS: Readonly<Record<AgentMode, number>> = Object.freeze({
  [AgentMode.SHADOW]: 0,
  [AgentMode.ASSIST]: 0.88,
  [AgentMode.AUTONOMOUS]: 0.96,
});

/**
 * Minimum observation count before a proportion is treated as evidence.
 *
 * The HLD flags minimum volume as an open question. Answered here: a point
 * estimate crossing 88% on a handful of samples is noise, so graduation uses a
 * Wilson lower bound and refuses to consider cells below this count at all.
 */
export const MIN_GRADUATION_VOLUME = 30;
