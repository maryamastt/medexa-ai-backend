export { AgentMode } from '../../common/enums';

export enum ParseStatus {
  PARSED = 'PARSED',
  QUARANTINED = 'QUARANTINED',
}

/** Line-level ERA status (WP-80/81). Claim rollup reuses the same values (WP-82). */
export enum RemitLineStatus {
  MATCHED = 'MATCHED',
  UNDERPAID = 'UNDERPAID',
  SHORT_PAID = 'SHORT_PAID',
  UNMATCHED = 'UNMATCHED',
}

/** Claim-level reconciliation status — same members as RemitLineStatus (worst-line rollup). */
export const ReconStatus = RemitLineStatus;
export type ReconStatus = RemitLineStatus;

export enum InvestigationStatus {
  NONE = 'NONE',
  OPEN = 'OPEN',
  RESOLVED = 'RESOLVED',
}

export enum VarianceReasonCode {
  CONTRACTUAL_WRITE_OFF = 'CONTRACTUAL_WRITE_OFF',
  GENUINE_UNDERPAYMENT = 'GENUINE_UNDERPAYMENT',
  PAYER_ERROR = 'PAYER_ERROR',
}

export enum VarianceStatus {
  INVESTIGATING = 'INVESTIGATING',
  RECOVERED = 'RECOVERED',
  WRITTEN_OFF = 'WRITTEN_OFF',
}

export enum ReconExceptionKind {
  MISSING_REMIT_LINE = 'MISSING_REMIT_LINE',
  EXTRA_REMIT_LINE = 'EXTRA_REMIT_LINE',
  PARSE_FAILURE = 'PARSE_FAILURE',
  AMBIGUOUS_MATCH = 'AMBIGUOUS_MATCH',
}

export enum ReconExceptionStatus {
  OPEN = 'OPEN',
  RESOLVED = 'RESOLVED',
  DISCARDED = 'DISCARDED',
}

export enum ReconExceptionResolutionKind {
  CORRELATED = 'CORRELATED',
  UNPAID_ACTIVITY = 'UNPAID_ACTIVITY',
  DATA_DISCREPANCY = 'DATA_DISCREPANCY',
}

export enum PaymentStatus {
  NOT_DUE = 'NOT_DUE',
  PAID = 'PAID',
  PARTIALLY_PAID = 'PARTIALLY_PAID',
  DENIED = 'DENIED',
  /** Django: write-off close of a variance (Axis 5). */
  RECONCILED = 'RECONCILED',
}

export enum SubmissionStatus {
  NOT_READY = 'NOT_READY',
  READY = 'READY',
  VALIDATED = 'VALIDATED',
  SUBMITTED = 'SUBMITTED',
  ACKNOWLEDGED = 'ACKNOWLEDGED',
  REJECTED = 'REJECTED',
}

