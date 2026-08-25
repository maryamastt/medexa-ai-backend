export type FieldError = {
  path: string;
  message: string;
  code: string;
};

export class FhirValidationError extends Error {
  constructor(readonly errors: FieldError[]) {
    super(
      `FHIR R4 structural validation failed: ${errors.map((e) => `${e.path}: ${e.message}`).join('; ')}`,
    );
    this.name = 'FhirValidationError';
  }
}

export type ValidationResult = {
  resourceType: string;
  valid: boolean;
  errors: FieldError[];
};

export function raiseIfInvalid(result: ValidationResult): void {
  if (result.errors.length) {
    throw new FhirValidationError(result.errors);
  }
}
