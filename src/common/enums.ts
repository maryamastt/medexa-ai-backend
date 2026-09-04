/**
 * Shared enums aligned with Medexa claim / agent contracts.
 * Claim Submission persistence + API status mapping:
 *   ./claim-submission/status-mapping.ts
 */

/**
 * Case.status is a String in Prisma (introspected); keep a local enum for TS call sites.
 * Do not reintroduce a DB enum migration unless schema.prisma enums are preferred later.
 */
export enum CaseStatus {
  Pending = 'Pending',
  Approved = 'Approved',
  Denied = 'Denied',
  Escalated = 'Escalated',
}

/** DocumentationQuery.status — local TS enum (DB column is String). */
export enum QueryStatus {
  Open = 'Open',
  Closed = 'Closed',
  Answered = 'Answered',
}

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

/**
 * HLD §5.4 / SOW WP-62–68 — Pre-authorization pipeline stages.
 * Each stage maps to a WP activity the pre-auth agent runs in sequence.
 */
export enum PreauthLifecycleStage {
  /** WP-62 — policy-table lookup (deterministic, no model). */
  REQUIREMENT_DETERMINATION = 'REQUIREMENT_DETERMINATION',
  /** WP-63–65 — three-layer rule evaluation (Medexa → Regulatory → Learned). */
  ASSESS = 'ASSESS',
  /** WP-66/67 — narrative drafting + scoring. */
  DRAFT_NARRATIVE = 'DRAFT_NARRATIVE',
  /** WP-68 — ClaimResponse assembly + PriorRequest XML. */
  BUILD_PACKET = 'BUILD_PACKET',
  /** WP-68 — submission to payer. */
  SUBMIT = 'SUBMIT',
  /** WP-68 — ingesting decision. */
  INGEST_DECISION = 'INGEST_DECISION',
  /** WP-69 — routed to human reviewer via waitForTaskToken. */
  HUMAN_REVIEW = 'HUMAN_REVIEW',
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
