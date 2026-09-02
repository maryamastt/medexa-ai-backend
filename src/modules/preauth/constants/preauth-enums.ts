/**
 * Pre-Auth domain vocabulary — LLD Title Case in DB; API SCREAMING_SNAKE at HTTP edge.
 * Hexagonal: engine code never switches on wire formats.
 */
export enum ReviewStatus {
  PENDING = 'Pending',
  READY = 'Ready',
  IN_REVIEW = 'InReview',
  APPROVED = 'Approved',
  REJECTED = 'Rejected',
  ESCALATED = 'Escalated',
}

export enum SubmissionStatus {
  NOT_READY = 'NotReady',
  READY = 'Ready',
  SUBMITTED = 'Submitted',
  ACKNOWLEDGED = 'Acknowledged',
  REJECTED_TECHNICAL = 'RejectedTechnical',
  MORE_INFO = 'MoreInfo',
}

export enum PayerDecision {
  PENDING = 'Pending',
  APPROVED = 'Approved',
  PARTIAL = 'Partial',
  DENIED = 'Denied',
  MORE_INFO = 'MoreInfo',
}

export enum ReleaseState {
  BLOCKED = 'Blocked',
  RELEASED = 'Released',
  PENDING_PATIENT = 'PendingPatient',
}

export enum DocumentKind {
  IMAGING = 'Imaging',
  LAB = 'Lab',
  REFERRAL = 'Referral',
  CLINICAL_NOTE = 'ClinicalNote',
  OTHER = 'Other',
}

/** API Spec §5.6 decision surface for the agent (advisory). */
export type PreauthDecisionCode =
  | 'NOT_REQUIRED'
  | 'READY_FOR_HUMAN_REVIEW'
  | 'BLOCKED_MISSING_INFORMATION'
  | 'BLOCKED_RULE_VIOLATION'
  | 'RULE_NOT_AVAILABLE'
  | 'CONFLICTING_INFORMATION'
  | 'ESCALATION_REQUIRED';

export function toApiReviewStatus(status: string): string {
  return status.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase();
}

export function toApiSubmissionStatus(status: string): string {
  return status.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase();
}

export function toApiPayerDecision(status: string): string {
  return status.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase();
}
