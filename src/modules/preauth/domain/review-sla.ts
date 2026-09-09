/**
 * Review SLA state machine helpers (IMPROVEMENTS #30).
 *
 * The interrupt is persisted; this module makes the deadline explicit so queue
 * and review endpoints can surface breach / near-breach without the client
 * inferring it from timestamps alone.
 */

import { REVIEW_STATES_AWAITING_HUMAN } from '../constants/preauth-enums';

export const DEFAULT_REVIEW_SLA_MINUTES = 240;
export const DEFAULT_NEAR_BREACH_MINUTES = 30;

export interface ReviewSlaInput {
  /** When the assessment entered Pending review (auth createdAt). */
  startedAt: Date;
  now?: Date;
  slaMinutes?: number;
  nearBreachMinutes?: number;
}

export interface ReviewSlaState {
  slaMinutes: number;
  dueAt: string;
  /**
   * Minutes until the deadline. **Negative once breached** — API Spec §4.8
   * states this explicitly ("May be negative once breached").
   *
   * It was previously clamped at zero, which made every overdue item report
   * `0` and destroyed the only signal distinguishing one minute late from two
   * days late. HLD §8's third console principle is SLA salience — "Time
   * pressure in this domain is a compliance fact, not a nicety" — and a work
   * queue sorted by closeness to deadline (§8.3) cannot rank breached items
   * against each other if they all read zero. The sign is the information.
   */
  minutesRemaining: number;
  breached: boolean;
  nearBreach: boolean;
}

export function computeReviewSla(input: ReviewSlaInput): ReviewSlaState {
  const now = input.now ?? new Date();
  const slaMinutes = input.slaMinutes ?? DEFAULT_REVIEW_SLA_MINUTES;
  const nearBreachMinutes = input.nearBreachMinutes ?? DEFAULT_NEAR_BREACH_MINUTES;
  const dueAt = new Date(input.startedAt.getTime() + slaMinutes * 60_000);
  const msRemaining = dueAt.getTime() - now.getTime();
  // Not clamped — see `minutesRemaining` on ReviewSlaState.
  const minutesRemaining = Math.ceil(msRemaining / 60_000);
  const breached = msRemaining <= 0;
  const nearBreach = !breached && minutesRemaining <= nearBreachMinutes;

  return {
    slaMinutes,
    dueAt: dueAt.toISOString(),
    minutesRemaining,
    breached,
    nearBreach,
  };
}

export function reviewSlaForStatus(input: {
  reviewStatus: string;
  startedAt: Date | null | undefined;
  now?: Date;
  slaMinutes?: number;
}): ReviewSlaState | null {
  if (!input.startedAt) return null;
  /*
    A clock runs only while a human still owes a decision. `REVIEW_STATES_AWAITING_HUMAN`
    is the single definition of that set (it also carries the retired 'InReview'
    and 'Ready' spellings for rows written before the §3.5 migration), so the SLA
    surfaced on a queue row and the SLA the sweep escalates on cannot disagree.
  */
  if (!REVIEW_STATES_AWAITING_HUMAN.includes(input.reviewStatus)) {
    return null;
  }
  return computeReviewSla({
    startedAt: input.startedAt,
    now: input.now,
    slaMinutes: input.slaMinutes,
  });
}
