/**
 * Shared enums aligned with Medexa claim / agent contracts.
 * Expand as domain models land from the Medexa API contract.
 */
export enum AgentMode {
  AUTOMATIC = 'AUTOMATIC',
  ASSISTED = 'ASSISTED',
  MANUAL = 'MANUAL',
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
