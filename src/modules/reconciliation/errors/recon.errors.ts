/**
 * Reconciliation domain errors (recon-arch.txt §3 error codes).
 * Mapped to HTTP responses by ReconciliationExceptionFilter \u2014 scoped to ReconciliationController only.
 */

export class ReconNotFoundError extends Error {
  readonly code = 'NOT_FOUND';
  constructor(message: string) {
    super(message);
    this.name = 'ReconNotFoundError';
  }
}

export class ReconInvalidStateTransitionError extends Error {
  readonly code = 'INVALID_STATE_TRANSITION';
  constructor(message: string) {
    super(message);
    this.name = 'ReconInvalidStateTransitionError';
  }
}

export class ReconVersionConflictError extends Error {
  readonly code = 'VERSION_CONFLICT';
  constructor(message: string) {
    super(message);
    this.name = 'ReconVersionConflictError';
  }
}

export class ReconValidationFailedError extends Error {
  readonly code = 'VALIDATION_FAILED';
  constructor(message: string) {
    super(message);
    this.name = 'ReconValidationFailedError';
  }
}

export class ReconDuplicateResourceError extends Error {
  readonly code = 'DUPLICATE_RESOURCE';
  constructor(message: string) {
    super(message);
    this.name = 'ReconDuplicateResourceError';
  }
}
