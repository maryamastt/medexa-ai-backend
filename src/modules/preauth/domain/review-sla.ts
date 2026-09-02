/**
 * Review SLA state machine helpers (IMPROVEMENTS #30).
 *
 * The interrupt is persisted; this module makes the deadline explicit so queue
 * and review endpoints can surface breach / near-breach without the client
 * inferring it from timestamps alone.
 */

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
  const minutesRemaining = Math.max(0, Math.ceil(msRemaining / 60_000));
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
  if (input.reviewStatus !== 'Pending' && input.reviewStatus !== 'InReview') {
    return null;
  }
  return computeReviewSla({
    startedAt: input.startedAt,
    now: input.now,
    slaMinutes: input.slaMinutes,
  });
}
