/**
 * Shared enums aligned with Medexa claim / agent contracts.
 * Expand as domain models land from the Medexa API contract.
 */
export enum AgentMode {
  /** Alias kept for older Nest stubs. */
  AUTOMATIC = 'AUTOMATIC',
  /** Django AgentMode.AUTONOMOUS — auto-post / auto-flag when gate is clear. */
  AUTONOMOUS = 'AUTONOMOUS',
  ASSISTED = 'ASSISTED',
  MANUAL = 'MANUAL',
  SHADOW = 'SHADOW',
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
