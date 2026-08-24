import {
  ClaimSubmissionStatus,
  CaseSubmissionStatus,
  ResubmissionStatus,
  ScrubSeverity,
} from '@prisma/client';
import {
  SubmissionApiStatus,
  mapDbStatusToApi,
  mapDbSeverityToApi,
  isAwaitRemittance,
  AWAIT_REMITTANCE_CASE_SUBMISSION_STATUS,
} from './status-mapping';

describe('mapDbStatusToApi (API Spec §5.7)', () => {
  it('maps Scrubbing without blockers → DRAFT', () => {
    expect(
      mapDbStatusToApi({
        status: ClaimSubmissionStatus.Scrubbing,
        hasBlockerFinding: false,
        latestResubmissionStatus: null,
      }),
    ).toBe(SubmissionApiStatus.DRAFT);
  });

  it('maps Scrubbing with blockers → SCRUB_FAILED', () => {
    expect(
      mapDbStatusToApi({
        status: ClaimSubmissionStatus.Scrubbing,
        hasBlockerFinding: true,
        latestResubmissionStatus: null,
      }),
    ).toBe(SubmissionApiStatus.SCRUB_FAILED);
  });

  it('maps Submitted → SUBMITTED', () => {
    expect(
      mapDbStatusToApi({
        status: ClaimSubmissionStatus.Submitted,
        hasBlockerFinding: false,
        latestResubmissionStatus: null,
      }),
    ).toBe(SubmissionApiStatus.SUBMITTED);
  });

  it('maps Acknowledged → SUBMITTED_ACKNOWLEDGED', () => {
    expect(
      mapDbStatusToApi({
        status: ClaimSubmissionStatus.Acknowledged,
        hasBlockerFinding: false,
        latestResubmissionStatus: null,
      }),
    ).toBe(SubmissionApiStatus.SUBMITTED_ACKNOWLEDGED);
  });

  it('maps Rejected without resubmission → REJECTED', () => {
    expect(
      mapDbStatusToApi({
        status: ClaimSubmissionStatus.Rejected,
        hasBlockerFinding: false,
        latestResubmissionStatus: null,
      }),
    ).toBe(SubmissionApiStatus.REJECTED);
  });

  it('maps Rejected + in-flight resubmission → RESUBMITTED', () => {
    expect(
      mapDbStatusToApi({
        status: ClaimSubmissionStatus.Rejected,
        hasBlockerFinding: false,
        latestResubmissionStatus: ResubmissionStatus.Submitted,
      }),
    ).toBe(SubmissionApiStatus.RESUBMITTED);
  });

  it('maps Rejected + rejected again resubmission → RESUBMITTED', () => {
    expect(
      mapDbStatusToApi({
        status: ClaimSubmissionStatus.Rejected,
        hasBlockerFinding: false,
        latestResubmissionStatus: ResubmissionStatus.Rejected,
      }),
    ).toBe(SubmissionApiStatus.RESUBMITTED);
  });

  it('maps Rejected + acknowledged resubmission → SUBMITTED_ACKNOWLEDGED', () => {
    expect(
      mapDbStatusToApi({
        status: ClaimSubmissionStatus.Rejected,
        hasBlockerFinding: false,
        latestResubmissionStatus: ResubmissionStatus.Acknowledged,
      }),
    ).toBe(SubmissionApiStatus.SUBMITTED_ACKNOWLEDGED);
  });
});

describe('AwaitRemittance (case axis)', () => {
  it('uses CaseSubmissionStatus.Acknowledged as AwaitRemittance', () => {
    expect(AWAIT_REMITTANCE_CASE_SUBMISSION_STATUS).toBe(
      CaseSubmissionStatus.Acknowledged,
    );
    expect(isAwaitRemittance(CaseSubmissionStatus.Acknowledged)).toBe(true);
    expect(isAwaitRemittance(CaseSubmissionStatus.Submitted)).toBe(false);
  });
});

describe('mapDbSeverityToApi', () => {
  it('uppercases severity for API', () => {
    expect(mapDbSeverityToApi(ScrubSeverity.Blocker)).toBe('BLOCKER');
    expect(mapDbSeverityToApi(ScrubSeverity.Warning)).toBe('WARNING');
  });
});
