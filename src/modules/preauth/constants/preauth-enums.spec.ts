import {
  PayerDecision,
  REVIEW_STATES_AWAITING_HUMAN,
  ReviewStatus,
  SubmissionStatus,
  derivePreAuthStatus,
  normalizePayerDecisionValue,
  normalizeReviewStatus,
  normalizeSubmissionStatus,
  toApiPayerDecision,
  toApiReviewStatus,
} from './preauth-enums';

/**
 * The vocabulary is a contract, not a convention — LLD §3.5 says values are
 * "stored verbatim as shown". These assertions are what make a future rename a
 * failing test rather than a silent drift back.
 */
describe('pre-auth status vocabulary — LLD §3.5', () => {
  it('stores exactly the registry values for each axis', () => {
    expect(Object.values(ReviewStatus).sort()).toEqual(
      ['Accepted', 'Changed', 'Escalated', 'NotRequired', 'Pending'].sort(),
    );
    expect(Object.values(SubmissionStatus).sort()).toEqual(
      ['Acknowledged', 'NotReady', 'Ready', 'Rejected', 'Submitted'].sort(),
    );
    expect(Object.values(PayerDecision).sort()).toEqual(
      [
        'Approved',
        'Denied',
        'MoreInformationRequired',
        'PartiallyApproved',
        'Pending',
      ].sort(),
    );
  });

  it('keeps Accepted and Changed distinct', () => {
    /*
      The whole point of the §3.5 review axis. `REVIEW_STATUS_FOR` previously
      mapped Approve and Override onto one value, which erased the first two of
      the six Group N contract dimensions — what the agent recommended versus
      what the human did — and with them the divergence signal WP-112 mines for
      L3 rules.
    */
    expect(ReviewStatus.ACCEPTED).not.toBe(ReviewStatus.CHANGED);
  });

  it('has no MoreInfo on the submission axis', () => {
    // "The payer wants more information" is a payer decision, not a stage of our
    // send-to-payer lifecycle. Holding it on both axes is the status collapse the
    // SOW calls the most common modelling error it guards against.
    expect(Object.values(SubmissionStatus)).not.toContain('MoreInfo');
  });
});

describe('folding pre-§3.5 stored values', () => {
  it('maps retired review values onto the registry', () => {
    expect(normalizeReviewStatus('Approved')).toBe(ReviewStatus.ACCEPTED);
    expect(normalizeReviewStatus('Rejected')).toBe(ReviewStatus.CHANGED);
    expect(normalizeReviewStatus('InReview')).toBe(ReviewStatus.PENDING);
    expect(normalizeReviewStatus('Ready')).toBe(ReviewStatus.PENDING);
  });

  it('maps retired submission and payer values', () => {
    expect(normalizeSubmissionStatus('RejectedTechnical')).toBe(SubmissionStatus.REJECTED);
    expect(normalizeSubmissionStatus('MoreInfo')).toBe(SubmissionStatus.READY);
    expect(normalizePayerDecisionValue('Partial')).toBe(PayerDecision.PARTIALLY_APPROVED);
    expect(normalizePayerDecisionValue('MoreInfo')).toBe(
      PayerDecision.MORE_INFORMATION_REQUIRED,
    );
  });

  it('passes an unrecognised value through unchanged', () => {
    // Total by design: a value added upstream must not be silently rewritten to
    // something this build happens to know about.
    expect(normalizeReviewStatus('SomethingNew')).toBe('SomethingNew');
    expect(normalizePayerDecisionValue('SomethingNew')).toBe('SomethingNew');
  });

  it('keeps retired review states in the SLA sweep predicate', () => {
    // A row written by an instance still on the previous build mid-rollout must
    // not drop out of the breach sweep — an SLA alert that never fires leaves no
    // trace of itself.
    expect(REVIEW_STATES_AWAITING_HUMAN).toContain(ReviewStatus.PENDING);
    expect(REVIEW_STATES_AWAITING_HUMAN).toContain('InReview');
    expect(REVIEW_STATES_AWAITING_HUMAN).toContain('Ready');
  });
});

describe('HTTP-edge projection — API Spec §4.10 / §5.6', () => {
  it('projects PartiallyApproved as PARTIAL, not PARTIALLY_APPROVED', () => {
    /*
      The reason the payer projection is a stated map rather than a case
      transform: §5.6 names the ClaimResponse outcome `PARTIAL`, while §3.5
      stores `PartiallyApproved`. A mechanical camel→SNAKE emits a value the
      contract does not define and no conforming client would match.
    */
    expect(toApiPayerDecision(PayerDecision.PARTIALLY_APPROVED)).toBe('PARTIAL');
    expect(toApiPayerDecision('Partial')).toBe('PARTIAL');
  });

  it('projects the remaining payer values as the catalogue names them', () => {
    expect(toApiPayerDecision(PayerDecision.APPROVED)).toBe('APPROVED');
    expect(toApiPayerDecision(PayerDecision.DENIED)).toBe('DENIED');
    expect(toApiPayerDecision(PayerDecision.MORE_INFORMATION_REQUIRED)).toBe(
      'MORE_INFORMATION_REQUIRED',
    );
  });

  it('projects review status in SCREAMING_SNAKE', () => {
    expect(toApiReviewStatus(ReviewStatus.NOT_REQUIRED)).toBe('NOT_REQUIRED');
    expect(toApiReviewStatus(ReviewStatus.ACCEPTED)).toBe('ACCEPTED');
    // Legacy rows project to the value the contract defines, not the stored one.
    expect(toApiReviewStatus('Approved')).toBe('ACCEPTED');
  });
});

describe('derivePreAuthStatus — §4.10 PreAuthStatus', () => {
  const base = {
    requirement: 'Required',
    reviewStatus: ReviewStatus.PENDING,
    payerDecision: PayerDecision.PENDING,
  };

  it("reports the payer's answer once it exists", () => {
    expect(
      derivePreAuthStatus({ ...base, payerDecision: PayerDecision.APPROVED }),
    ).toBe('APPROVED');
    expect(
      derivePreAuthStatus({ ...base, payerDecision: PayerDecision.PARTIALLY_APPROVED }),
    ).toBe('PARTIAL');
    expect(derivePreAuthStatus({ ...base, payerDecision: PayerDecision.DENIED })).toBe(
      'DENIED',
    );
  });

  it('reports NOT_REQUIRED when no payer gates the service', () => {
    expect(derivePreAuthStatus({ ...base, requirement: 'NotRequired' })).toBe(
      'NOT_REQUIRED',
    );
  });

  it('reports PENDING_HUMAN_REVIEW while a human still owes a decision', () => {
    expect(derivePreAuthStatus(base)).toBe('PENDING_HUMAN_REVIEW');
    expect(
      derivePreAuthStatus({ ...base, reviewStatus: ReviewStatus.ESCALATED }),
    ).toBe('PENDING_HUMAN_REVIEW');
  });

  it('does not let a human decision be read as a payer decision', () => {
    /*
      A reviewer accepting the recommendation is not the payer approving it. The
      derived status must stay REQUIRED until the payer answers — reporting
      APPROVED here would be the same category of error as serving the WP-68
      draft from the payer-response endpoint.
    */
    expect(
      derivePreAuthStatus({ ...base, reviewStatus: ReviewStatus.ACCEPTED }),
    ).toBe('REQUIRED');
  });
});
