/**
 * Claim Submission status contracts.
 *
 * Persistence (LLD §3.3.7 / Prisma ClaimSubmissionStatus):
 *   Scrubbing | Submitted | Acknowledged | Rejected
 *
 * API (API Spec §5.7 SubmissionStatus) — never stored as claim_submission.status:
 *   DRAFT | SCRUB_FAILED | SUBMITTED | SUBMITTED_ACKNOWLEDGED | REJECTED | RESUBMITTED
 *
 * Case axis AwaitRemittance = Case.submissionStatus Acknowledged (WP-76).
 */

import {
  ClaimSubmissionStatus,
  CaseSubmissionStatus,
  ResubmissionStatus,
  ScrubSeverity,
} from '@prisma/client';

/** API Spec §5.7 submission-status vocabulary (response / DTO only). */
export enum SubmissionApiStatus {
  DRAFT = 'DRAFT',
  SCRUB_FAILED = 'SCRUB_FAILED',
  SUBMITTED = 'SUBMITTED',
  SUBMITTED_ACKNOWLEDGED = 'SUBMITTED_ACKNOWLEDGED',
  REJECTED = 'REJECTED',
  RESUBMITTED = 'RESUBMITTED',
}

/** Inputs for one-way DB → API mapping (map_db_status_to_api). */
export type ClaimSubmissionStatusSource = {
  status: ClaimSubmissionStatus;
  /** True when any Blocker scrub finding exists (pre-submit scrub). */
  hasBlockerFinding: boolean;
  latestResubmissionStatus: ResubmissionStatus | null;
};

/**
 * DB claim_submission.status → API SubmissionStatus.
 * Rejected + in-flight/rejected resub → RESUBMITTED; Rejected + ack'd resub → SUBMITTED_ACKNOWLEDGED.
 */
export function mapDbStatusToApi(
  source: ClaimSubmissionStatusSource,
): SubmissionApiStatus {
  switch (source.status) {
    case ClaimSubmissionStatus.Scrubbing:
      return source.hasBlockerFinding
        ? SubmissionApiStatus.SCRUB_FAILED
        : SubmissionApiStatus.DRAFT;
    case ClaimSubmissionStatus.Submitted:
      return SubmissionApiStatus.SUBMITTED;
    case ClaimSubmissionStatus.Acknowledged:
      return SubmissionApiStatus.SUBMITTED_ACKNOWLEDGED;
    case ClaimSubmissionStatus.Rejected: {
      if (source.latestResubmissionStatus === null) {
        return SubmissionApiStatus.REJECTED;
      }
      if (source.latestResubmissionStatus === ResubmissionStatus.Acknowledged) {
        return SubmissionApiStatus.SUBMITTED_ACKNOWLEDGED;
      }
      return SubmissionApiStatus.RESUBMITTED;
    }
    default: {
      const _exhaustive: never = source.status;
      return _exhaustive;
    }
  }
}

/** WP-76: DHPO ack places the case in AwaitRemittance. */
export const AWAIT_REMITTANCE_CASE_SUBMISSION_STATUS =
  CaseSubmissionStatus.Acknowledged;

export function isAwaitRemittance(
  caseSubmissionStatus: CaseSubmissionStatus,
): boolean {
  return caseSubmissionStatus === AWAIT_REMITTANCE_CASE_SUBMISSION_STATUS;
}

export function mapDbSeverityToApi(
  severity: ScrubSeverity | string,
): 'BLOCKER' | 'WARNING' {
  return severity === ScrubSeverity.Blocker || severity === 'Blocker'
    ? 'BLOCKER'
    : 'WARNING';
}

export {
  ClaimSubmissionStatus,
  CaseSubmissionStatus,
  ResubmissionStatus,
  ScrubSeverity,
  ResubmissionType,
  EclaimTransactionType,
  PreAuthDecision,
} from '@prisma/client';
