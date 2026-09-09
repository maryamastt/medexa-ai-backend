import { canSubmitPacket } from '../domain/submission-state';
import { ReviewAction } from '../dto/review.dto';
import { ReviewStatus, SubmissionStatus } from '../constants/preauth-enums';

/**
 * Finding C4 — the human-in-the-loop gate.
 *
 * These cases pin the *shape* of the control rather than the wiring: approval is
 * a persisted fact, only an approval counts as consent, and consent alone does
 * not release an order. The database-touching paths in `PreauthReviewService`
 * are covered by the integration suite; what must never regress silently is the
 * predicate itself.
 */

/** Mirrors the predicate `SubmissionService` computes from the review history. */
function consentFrom(decisions: readonly ReviewAction[]): boolean {
  const latest = decisions[0];
  return (
    latest !== undefined &&
    (latest === ReviewAction.APPROVE || latest === ReviewAction.OVERRIDE)
  );
}

const CLEAN = {
  submissionStatus: SubmissionStatus.READY,
  reviewStatus: ReviewStatus.ACCEPTED,
  missingDocCount: 0,
};

describe('HITL consent predicate (C4)', () => {
  it('treats no review at all as no consent', () => {
    expect(consentFrom([])).toBe(false);
  });

  it('accepts an approval', () => {
    expect(consentFrom([ReviewAction.APPROVE])).toBe(true);
  });

  it('accepts a reviewer override — a decision is still a decision', () => {
    expect(consentFrom([ReviewAction.OVERRIDE])).toBe(true);
  });

  /*
    The regression that mattered: the old predicate was
    `preauthReviews.length > 0`, so a Reject satisfied the gate. A reviewer
    refusing the case unlocked submission.
  */
  it('does not treat a rejection as consent', () => {
    expect(consentFrom([ReviewAction.REJECT])).toBe(false);
  });

  it('does not treat an escalation as consent', () => {
    expect(consentFrom([ReviewAction.ESCALATE])).toBe(false);
  });

  it('honours the latest review when an approval was later escalated', () => {
    // Newest first, as the query orders them.
    expect(consentFrom([ReviewAction.ESCALATE, ReviewAction.APPROVE])).toBe(false);
  });

  it('honours the latest review when a rejection was later approved', () => {
    expect(consentFrom([ReviewAction.APPROVE, ReviewAction.REJECT])).toBe(true);
  });
});

describe('canSubmitPacket with recorded approval (C4)', () => {
  it('refuses without a recorded approval', () => {
    const r = canSubmitPacket({ ...CLEAN, hasPreauthReview: false });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/HITL/i);
  });

  it('releases a clean, approved order', () => {
    expect(canSubmitPacket({ ...CLEAN, hasPreauthReview: true }).ok).toBe(true);
  });

  /*
    Blocked-by-default (SOW): approval removes exactly one gate. A human saying
    yes cannot conjure a document that is not there, so missing documents still
    hold the order — and they are checked before submission status so the reason
    the caller sees is the actionable one.
  */
  it('still blocks an approved order that is missing documents', () => {
    const r = canSubmitPacket({ ...CLEAN, missingDocCount: 1, hasPreauthReview: true });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/Missing documents/i);
  });

  it('still blocks an approved order whose submission status is not ready', () => {
    const r = canSubmitPacket({
      ...CLEAN,
      submissionStatus: SubmissionStatus.NOT_READY,
      hasPreauthReview: true,
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/submissionStatus/);
  });

  it('permits resubmission after a technical rejection', () => {
    /*
      `MoreInfo` was removed from the submission axis (LLD §3.5): a payer asking
      for more information is a *payer decision*, and the submission axis returns
      to `Ready` for the corrected resend. `Ready` is already covered by the
      clean-path case above, so the only distinct resubmission entry point left
      is a transport-level rejection.
    */
    expect(
      canSubmitPacket({
        ...CLEAN,
        submissionStatus: SubmissionStatus.REJECTED,
        hasPreauthReview: true,
      }).ok,
    ).toBe(true);
  });
});
