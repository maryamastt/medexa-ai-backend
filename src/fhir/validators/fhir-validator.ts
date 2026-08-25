import { INVARIANTS } from './invariants';
import {
  raiseIfInvalid,
  type FieldError,
  type ValidationResult,
  FhirValidationError,
} from './errors';

const REQUIRED_RESOURCE_TYPE: Record<string, string[]> = {
  Patient: ['resourceType', 'identifier', 'name'],
  Coverage: ['resourceType', 'identifier', 'status', 'beneficiary', 'payor'],
  Claim: ['resourceType', 'status', 'type', 'use', 'patient', 'created', 'insurer', 'insurance'],
  Encounter: ['resourceType', 'status', 'class', 'subject', 'period'],
  Condition: ['resourceType', 'code', 'subject', 'category'],
  Procedure: ['resourceType', 'status', 'code', 'subject', 'encounter'],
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

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function issue(path: string, message: string, code: string): FieldError {
  return { path, message, code };
}

function arrayAt(
  resource: Record<string, unknown>,
  field: string,
  errors: FieldError[],
  required = false,
): unknown[] | undefined {
  const value = resource[field];
  if (value == null) return undefined;
  if (!Array.isArray(value)) {
    errors.push(issue(field, `'${field}' must be an array.`, 'structure-type'));
    return undefined;
  }
  if (required && value.length === 0) {
    errors.push(issue(field, `Required array '${field}' must not be empty.`, 'structure-required'));
  }
  return value;
}

function requiredString(
  object: Record<string, unknown>,
  field: string,
  path: string,
  errors: FieldError[],
) {
  const value = object[field];
  if (typeof value !== 'string' || !value.trim()) {
    errors.push(issue(`${path}.${field}`, `'${field}' must be a non-empty string.`, value == null ? 'structure-required' : 'structure-primitive'));
  }
}

function optionalString(
  object: Record<string, unknown>,
  field: string,
  path: string,
  errors: FieldError[],
) {
  const value = object[field];
  if (value != null && typeof value !== 'string') {
    errors.push(issue(`${path}.${field}`, `'${field}' must be a string.`, 'structure-primitive'));
  }
}

function validateIdentifier(value: unknown, path: string, errors: FieldError[]) {
  if (!isObject(value)) {
    errors.push(issue(path, 'Identifier must be an object.', 'structure-type'));
    return;
  }
  requiredString(value, 'system', path, errors);
  requiredString(value, 'value', path, errors);
}

function validateIdentifiers(resource: Record<string, unknown>, errors: FieldError[], required: boolean) {
  const identifiers = arrayAt(resource, 'identifier', errors, required);
  identifiers?.forEach((identifier, index) =>
    validateIdentifier(identifier, `identifier[${index}]`, errors),
  );
}

function validateReference(value: unknown, path: string, errors: FieldError[]) {
  if (Array.isArray(value)) {
    errors.push(issue(path, `'${path}' has maximum cardinality 1.`, 'structure-cardinality'));
    return;
  }
  if (!isObject(value)) {
    errors.push(issue(path, 'Reference must be an object.', 'structure-type'));
    return;
  }
  optionalString(value, 'reference', path, errors);
  optionalString(value, 'type', path, errors);
  optionalString(value, 'display', path, errors);
  if (value.identifier != null) validateIdentifier(value.identifier, `${path}.identifier`, errors);
  const hasReference = typeof value.reference === 'string' && value.reference.trim();
  const hasIdentifier = isObject(value.identifier);
  if (!hasReference && !hasIdentifier) {
    errors.push(issue(path, 'Reference must contain reference or identifier.', 'structure-required'));
  }
}

function validateCoding(value: unknown, path: string, errors: FieldError[]) {
  if (Array.isArray(value)) {
    errors.push(issue(path, `'${path}' has maximum cardinality 1.`, 'structure-cardinality'));
    return;
  }
  if (!isObject(value)) {
    errors.push(issue(path, 'Coding must be an object.', 'structure-type'));
    return;
  }
  requiredString(value, 'system', path, errors);
  requiredString(value, 'code', path, errors);
  optionalString(value, 'display', path, errors);
}

function validateCodeableConcept(value: unknown, path: string, errors: FieldError[]) {
  if (Array.isArray(value)) {
    errors.push(issue(path, `'${path}' has maximum cardinality 1.`, 'structure-cardinality'));
    return;
  }
  if (!isObject(value)) {
    errors.push(issue(path, 'CodeableConcept must be an object.', 'structure-type'));
    return;
  }
  const coding = value.coding;
  if (!Array.isArray(coding) || coding.length === 0) {
    errors.push(issue(`${path}.coding`, 'coding must be a non-empty array.', coding == null ? 'structure-required' : 'structure-type'));
    return;
  }
  coding.forEach((entry, index) => validateCoding(entry, `${path}.coding[${index}]`, errors));
}

function validatePeriod(value: unknown, path: string, errors: FieldError[], requireStart = false) {
  if (Array.isArray(value)) {
    errors.push(issue(path, `'${path}' has maximum cardinality 1.`, 'structure-cardinality'));
    return;
  }
  if (!isObject(value)) {
    errors.push(issue(path, 'Period must be an object.', 'structure-type'));
    return;
  }
  if (requireStart) requiredString(value, 'start', path, errors);
  else optionalString(value, 'start', path, errors);
  optionalString(value, 'end', path, errors);
  for (const field of ['start', 'end']) {
    const primitive = value[field];
    if (typeof primitive === 'string' && Number.isNaN(Date.parse(primitive))) {
      errors.push(issue(`${path}.${field}`, `'${field}' must be a valid FHIR date/dateTime.`, 'structure-primitive'));
    }
  }
}

function validateSequence(value: unknown, path: string, errors: FieldError[]) {
  if (!Number.isInteger(value) || Number(value) < 1) {
    errors.push(issue(path, 'sequence must be a positive integer.', 'structure-primitive'));
  }
}

function profileErrors(resource: Record<string, unknown>, resourceType: string): FieldError[] {
  const errors: FieldError[] = [];
  validateIdentifiers(resource, errors, resourceType === 'Patient' || resourceType === 'Coverage');

  if (resourceType === 'Patient') {
    const names = arrayAt(resource, 'name', errors, true);
    names?.forEach((value, index) => {
      const path = `name[${index}]`;
      if (!isObject(value)) return errors.push(issue(path, 'HumanName must be an object.', 'structure-type'));
      const hasText = typeof value.text === 'string' && value.text.trim();
      const hasFamily = typeof value.family === 'string' && value.family.trim();
      const hasGiven = Array.isArray(value.given) && value.given.some((v) => typeof v === 'string' && v.trim());
      if (!hasText && !hasFamily && !hasGiven) errors.push(issue(path, 'HumanName must contain text, family, or given.', 'structure-required'));
      if (value.given != null && (!Array.isArray(value.given) || value.given.some((v) => typeof v !== 'string'))) errors.push(issue(`${path}.given`, 'given must be an array of strings.', 'structure-primitive'));
    });
    optionalString(resource, 'gender', 'Patient', errors);
    optionalString(resource, 'birthDate', 'Patient', errors);
    if (typeof resource.birthDate === 'string' && !/^\d{4}-\d{2}-\d{2}$/.test(resource.birthDate)) errors.push(issue('birthDate', 'birthDate must have FHIR date shape YYYY-MM-DD.', 'structure-primitive'));
  }

  if (resourceType === 'Coverage') {
    requiredString(resource, 'status', 'Coverage', errors);
    if (resource.beneficiary != null) validateReference(resource.beneficiary, 'beneficiary', errors);
    if (resource.subscriber != null) validateReference(resource.subscriber, 'subscriber', errors);
    const payors = arrayAt(resource, 'payor', errors, true);
    payors?.forEach((value, index) => validateReference(value, `payor[${index}]`, errors));
    if (resource.period != null) validatePeriod(resource.period, 'period', errors);
  }

  if (resourceType === 'Encounter') {
    requiredString(resource, 'status', 'Encounter', errors);
    if (resource.class != null) validateCoding(resource.class, 'class', errors);
    if (resource.subject != null) validateReference(resource.subject, 'subject', errors);
    if (resource.period != null) validatePeriod(resource.period, 'period', errors, true);
    const participants = arrayAt(resource, 'participant', errors);
    participants?.forEach((value, index) => {
      const path = `participant[${index}]`;
      if (!isObject(value)) return errors.push(issue(path, 'Encounter participant must be an object.', 'structure-type'));
      if (value.individual == null) errors.push(issue(`${path}.individual`, 'participant.individual is required.', 'structure-required'));
      else validateReference(value.individual, `${path}.individual`, errors);
    });
    if (resource.serviceProvider != null) validateReference(resource.serviceProvider, 'serviceProvider', errors);
  }

  if (resourceType === 'Condition') {
    if (resource.code != null) validateCodeableConcept(resource.code, 'code', errors);
    if (resource.subject != null) validateReference(resource.subject, 'subject', errors);
    const categories = arrayAt(resource, 'category', errors, true);
    categories?.forEach((value, index) => validateCodeableConcept(value, `category[${index}]`, errors));
    if (resource.encounter != null) validateReference(resource.encounter, 'encounter', errors);
  }

  if (resourceType === 'Procedure') {
    requiredString(resource, 'status', 'Procedure', errors);
    if (resource.code != null) validateCodeableConcept(resource.code, 'code', errors);
    if (resource.subject != null) validateReference(resource.subject, 'subject', errors);
    if (resource.encounter != null) validateReference(resource.encounter, 'encounter', errors);
    const performers = arrayAt(resource, 'performer', errors);
    performers?.forEach((value, index) => {
      const path = `performer[${index}]`;
      if (!isObject(value)) return errors.push(issue(path, 'Procedure performer must be an object.', 'structure-type'));
      if (value.actor == null) errors.push(issue(`${path}.actor`, 'performer.actor is required.', 'structure-required'));
      else validateReference(value.actor, `${path}.actor`, errors);
    });
  }

  if (resourceType === 'Claim') {
    requiredString(resource, 'status', 'Claim', errors);
    requiredString(resource, 'use', 'Claim', errors);
    requiredString(resource, 'created', 'Claim', errors);
    if (typeof resource.created === 'string' && Number.isNaN(Date.parse(resource.created))) errors.push(issue('created', 'created must be a valid FHIR dateTime.', 'structure-primitive'));
    if (resource.type != null) validateCodeableConcept(resource.type, 'type', errors);
    if (resource.patient != null) validateReference(resource.patient, 'patient', errors);
    if (resource.insurer != null) validateReference(resource.insurer, 'insurer', errors);
    const diagnoses = arrayAt(resource, 'diagnosis', errors, true);
    diagnoses?.forEach((value, index) => {
      const path = `diagnosis[${index}]`;
      if (!isObject(value)) return errors.push(issue(path, 'Claim diagnosis must be an object.', 'structure-type'));
      validateSequence(value.sequence, `${path}.sequence`, errors);
      if (value.diagnosisReference == null) errors.push(issue(`${path}.diagnosisReference`, 'diagnosisReference is required.', 'structure-required'));
      else validateReference(value.diagnosisReference, `${path}.diagnosisReference`, errors);
    });
    const insurance = arrayAt(resource, 'insurance', errors, true);
    insurance?.forEach((value, index) => {
      const path = `insurance[${index}]`;
      if (!isObject(value)) return errors.push(issue(path, 'Claim insurance must be an object.', 'structure-type'));
      validateSequence(value.sequence, `${path}.sequence`, errors);
      if (typeof value.focal !== 'boolean') errors.push(issue(`${path}.focal`, 'focal must be a boolean.', 'structure-primitive'));
      if (value.coverage == null) errors.push(issue(`${path}.coverage`, 'coverage is required.', 'structure-required'));
      else validateReference(value.coverage, `${path}.coverage`, errors);
    });
    const items = arrayAt(resource, 'item', errors, true);
    items?.forEach((value, index) => {
      const path = `item[${index}]`;
      if (!isObject(value)) return errors.push(issue(path, 'Claim item must be an object.', 'structure-type'));
      validateSequence(value.sequence, `${path}.sequence`, errors);
      if (value.productOrService == null) errors.push(issue(`${path}.productOrService`, 'productOrService is required.', 'structure-required'));
      else validateCodeableConcept(value.productOrService, `${path}.productOrService`, errors);
    });
    if (resource.billablePeriod != null) validatePeriod(resource.billablePeriod, 'billablePeriod', errors);
  }
  return errors;
}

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
  errors.push(...profileErrors(resource, resourceType));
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
