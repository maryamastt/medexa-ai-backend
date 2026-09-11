import {
  computeReviewSla,
  DEFAULT_REVIEW_SLA_MINUTES,
  reviewSlaForStatus,
} from './review-sla';

describe('review-sla', () => {
  const startedAt = new Date('2026-08-24T10:00:00.000Z');

  it('reports breached when past due', () => {
    const state = computeReviewSla({
      startedAt,
      now: new Date('2026-08-24T15:00:00.000Z'),
      slaMinutes: 240,
    });
    expect(state.breached).toBe(true);
    /*
      Negative, not clamped to zero — API Spec §4.8 states minutesRemaining
      "may be negative once breached". Clamping made one minute late and two
      days late report the same number, which is precisely the distinction a
      deadline-sorted work queue (HLD §8.3) has to rank on.
    */
    expect(state.minutesRemaining).toBe(-60);
  });

  it('flags near breach inside the warning window', () => {
    const state = computeReviewSla({
      startedAt,
      now: new Date('2026-08-24T13:45:00.000Z'),
      slaMinutes: 240,
      nearBreachMinutes: 30,
    });
    expect(state.breached).toBe(false);
    expect(state.nearBreach).toBe(true);
  });

  it('returns null for terminal review statuses', () => {
    expect(
      reviewSlaForStatus({
        reviewStatus: 'Approved',
        startedAt,
      }),
    ).toBeNull();
  });

  it('defaults to four-hour SLA', () => {
    const state = reviewSlaForStatus({
      reviewStatus: 'Pending',
      startedAt,
      now: startedAt,
    });
    expect(state?.slaMinutes).toBe(DEFAULT_REVIEW_SLA_MINUTES);
  });
});
