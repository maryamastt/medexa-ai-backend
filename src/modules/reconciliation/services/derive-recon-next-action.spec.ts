import {
  InvestigationStatus,
  ReconStatus,
  VarianceStatus,
} from '../enums';
import {
  deriveReconNextAction,
  denialInFlightForRecon,
  mapAppealStatusToWorklist,
} from './derive-recon-next-action';

describe('deriveReconNextAction (WP-79–86)', () => {
  it('returns INVESTIGATE when open exceptions remain even if investigation status is stale', () => {
    expect(
      deriveReconNextAction({
        openExceptionCount: 1,
        investigationStatus: InvestigationStatus.NONE,
        rollupStatus: ReconStatus.UNMATCHED,
        hasShortfallLines: false,
      }),
    ).toBe('INVESTIGATE');
  });

  it('returns POST_PAYMENT after exception gate clears on Unmatched (SCN-018)', () => {
    expect(
      deriveReconNextAction({
        openExceptionCount: 0,
        investigationStatus: InvestigationStatus.RESOLVED,
        rollupStatus: ReconStatus.UNMATCHED,
        hasShortfallLines: false,
      }),
    ).toBe('POST_PAYMENT');
  });

  it('returns FLAG_VARIANCE only for underpaid/short-paid with shortfall lines (SCN-019)', () => {
    expect(
      deriveReconNextAction({
        openExceptionCount: 0,
        investigationStatus: InvestigationStatus.NONE,
        rollupStatus: ReconStatus.UNDERPAID,
        hasShortfallLines: true,
      }),
    ).toBe('FLAG_VARIANCE');
    expect(
      deriveReconNextAction({
        openExceptionCount: 0,
        investigationStatus: InvestigationStatus.NONE,
        rollupStatus: ReconStatus.UNMATCHED,
        hasShortfallLines: false,
      }),
    ).not.toBe('FLAG_VARIANCE');
  });

  it('returns IN_DENIALS when variance is routed and appeal is in flight', () => {
    expect(
      deriveReconNextAction({
        openExceptionCount: 0,
        investigationStatus: InvestigationStatus.NONE,
        rollupStatus: ReconStatus.UNDERPAID,
        varianceStatus: VarianceStatus.INVESTIGATING,
        routedToAppeal: true,
        denialStatus: 'in_appeal',
        denialCaseId: '11111111-1111-4111-8111-111111111111',
        hasShortfallLines: true,
      }),
    ).toBe('IN_DENIALS');
  });

  it('does not return IN_DENIALS when routed but denial case was never materialized', () => {
    expect(
      deriveReconNextAction({
        openExceptionCount: 0,
        investigationStatus: InvestigationStatus.NONE,
        rollupStatus: ReconStatus.UNDERPAID,
        varianceStatus: VarianceStatus.INVESTIGATING,
        routedToAppeal: true,
        denialStatus: 'in_appeal',
        hasShortfallLines: true,
      }),
    ).toBe('RESOLVE_VARIANCE');
  });

  it('returns REMITTANCE_DISPUTE when data issue hold is set', () => {
    expect(
      deriveReconNextAction({
        openExceptionCount: 0,
        investigationStatus: InvestigationStatus.RESOLVED,
        rollupStatus: ReconStatus.UNMATCHED,
        hasShortfallLines: false,
        dataIssueFlag: true,
      }),
    ).toBe('REMITTANCE_DISPUTE');
  });

  it('returns RESOLVE_VARIANCE for investigating variance not routed to denials', () => {
    expect(
      deriveReconNextAction({
        openExceptionCount: 0,
        investigationStatus: InvestigationStatus.NONE,
        rollupStatus: ReconStatus.UNDERPAID,
        varianceStatus: VarianceStatus.INVESTIGATING,
        routedToAppeal: false,
        hasShortfallLines: true,
      }),
    ).toBe('RESOLVE_VARIANCE');
  });
});

describe('mapAppealStatusToWorklist', () => {
  it('maps Nest AppealStatus enums to FE denial_status vocabulary', () => {
    expect(mapAppealStatusToWorklist('PENDING', 'PENDING')).toBe('in_appeal');
    expect(mapAppealStatusToWorklist('WON', 'WON')).toBe('won');
    expect(mapAppealStatusToWorklist('LOST', 'LOST')).toBe('lost');
  });
});

describe('denialInFlightForRecon', () => {
  it('returns false for null/undefined — no synthetic in-flight block', () => {
    expect(denialInFlightForRecon(null)).toBe(false);
    expect(denialInFlightForRecon(undefined)).toBe(false);
  });
});
