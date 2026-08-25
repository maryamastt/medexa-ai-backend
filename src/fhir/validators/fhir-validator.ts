import { INVARIANTS } from './invariants';
import {
  raiseIfInvalid,
  type FieldError,
  type ValidationResult,
  FhirValidationError,
} from './errors';

const REQUIRED_RESOURCE_TYPE: Record<string, string[]> = {
  Patient: ['resourceType', 'identifier'],
  Coverage: ['resourceType', 'status', 'payor'],
  Claim: ['resourceType', 'status', 'type', 'use', 'patient', 'created', 'insurance'],
  Encounter: ['resourceType', 'status', 'class', 'subject'],
  Condition: ['resourceType', 'code', 'subject', 'category'],
  Procedure: ['resourceType', 'status', 'code', 'subject'],
  AuditEvent: ['resourceType', 'type', 'recorded', 'agent', 'source'],
  Provenance: ['resourceType', 'target', 'recorded', 'agent'],
  // WP-34 / WP-36 / WP-38 — schema cardinality only
  CoverageEligibilityRequest: [
    'resourceType',
    'status',
    'purpose',
    'patient',
    'created',
    'insurance',
  ],
  CoverageEligibilityResponse: [
    'resourceType',
    'status',
    'purpose',
    'outcome',
    'patient',
    'created',
    'insurance',
  ],
  ClaimResponse: [
    'resourceType',
    'status',
    'type',
    'use',
    'patient',
    'created',
    'insurer',
    'outcome',
  ],
  ExplanationOfBenefit: [
    'resourceType',
    'status',
    'type',
    'use',
    'patient',
    'created',
    'insurer',
    'outcome',
    'insurance',
    'item',
  ],
};

function structuralErrors(
  resource: Record<string, unknown>,
  resourceType: string,
): FieldError[] {
  const errors: FieldError[] = [];
  if (resource.resourceType !== resourceType) {
    errors.push({
      path: 'resourceType',
      message: `Must be ${resourceType}`,
      code: 'structure-resourceType',
    });
  }
  for (const field of REQUIRED_RESOURCE_TYPE[resourceType] ?? []) {
    if (field === 'resourceType') continue;
    const value = resource[field];
    if (value == null || (Array.isArray(value) && value.length === 0)) {
      errors.push({
        path: field,
        message: `Required element '${field}' is missing or empty.`,
        code: 'structure-required',
      });
    }
  }
  return errors;
}

/**
 * WP-41 — FHIR schema validation only (cardinality / required / invariants).
 * Not BRVR (WP-72). Gates writes before Group H consumes canonical Claim.
 */
export function validateResource(
  resource: Record<string, unknown>,
  resourceType: string,
): ValidationResult {
  const errors: FieldError[] = [
    ...structuralErrors(resource, resourceType),
  ];
  if (errors.some((e) => e.code === 'structure-resourceType')) {
    return { resourceType, valid: false, errors };
  }
  for (const invariant of INVARIANTS[resourceType] ?? []) {
    errors.push(...invariant(resource));
  }
  return { resourceType, valid: errors.length === 0, errors };
}

export function validateOrRaise(
  resource: Record<string, unknown>,
  resourceType: string,
): ValidationResult {
  const result = validateResource(resource, resourceType);
  raiseIfInvalid(result);
  return result;
}

export { FhirValidationError, type FieldError, type ValidationResult };
