/**
 * Shared enums aligned with Medexa claim / agent contracts.
 * Claim Submission persistence + API status mapping:
 *   ./claim-submission/status-mapping.ts
 */
/** LLD §6.8 / SOW Group L — Shadow | Assist | Autonomous per agent × payer. */
export enum AgentMode {
  SHADOW = 'SHADOW',
  ASSIST = 'ASSIST',
  AUTONOMOUS = 'AUTONOMOUS',
}

export enum DecisionOutcome {
  APPROVED = 'APPROVED',
  DENIED = 'DENIED',
  REVIEW = 'REVIEW',
  RETRYABLE = 'RETRYABLE',
  UNKNOWN = 'UNKNOWN',
}

export enum ClaimLifecycleStage {
  ASSEMBLY = 'ASSEMBLY',
  BRVR_SCRUB = 'BRVR_SCRUB',
  SUBMISSION = 'SUBMISSION',
  RECONCILIATION = 'RECONCILIATION',
  APPEALS = 'APPEALS',
}

export {
  SubmissionApiStatus,
  mapDbStatusToApi,
  mapDbSeverityToApi,
  isAwaitRemittance,
  AWAIT_REMITTANCE_CASE_SUBMISSION_STATUS,
} from './claim-submission/status-mapping';

/** WP-24/25 persistence enums — source of truth is prisma/schema.prisma. */
export {
  DocumentKind,
  DocumentScanStatus,
  EncounterType,
  DiagnosisType,
  ActivityCodeSystem,
} from '@prisma/client';
