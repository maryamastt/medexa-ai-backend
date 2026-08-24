import {
  validateResource,
  type FieldError,
} from '../../../fhir/validators/fhir-validator';

export type ClaimValidationError = FieldError;

/**
 * WP-41 gate used by WP-71 assembly.
 * Schema validation via Group D FhirValidator; submission path also requires use=claim.
 */
export function validateClaim(claim: Record<string, unknown>): ClaimValidationError[] {
  const errors = [...validateResource(claim, 'Claim').errors];
  if (claim.use !== 'claim') {
    // Submission-specific: outbound claim submit rejects preauthorization use.
    if (!errors.some((e) => e.code === 'claim-use')) {
      errors.push({
        path: 'use',
        message: 'Claim.use must be claim for submission',
        code: 'claim-use',
      });
    }
  }
  return errors;
}

export function validateClaimOrRaise(claim: Record<string, unknown>): void {
  const errors = validateClaim(claim);
  if (errors.length) {
    throw errors;
  }
}
