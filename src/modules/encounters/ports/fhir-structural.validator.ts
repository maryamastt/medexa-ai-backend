import { Injectable } from '@nestjs/common';

/**
 * WP-26 port — FHIR structural validation of encounter payloads.
 * TEMPORARY stub: accepts all structurally-shaped payloads until WP-26 lands.
 */
export abstract class FhirStructuralValidator {
  abstract validateEncounterCreate(payload: Record<string, unknown>): void;
  abstract validateDiagnoses(payload: Record<string, unknown>[]): void;
  abstract validateServiceLines(payload: Record<string, unknown>[]): void;
}

@Injectable()
export class StubFhirStructuralValidator extends FhirStructuralValidator {
  validateEncounterCreate(_payload: Record<string, unknown>): void {
    // TEMPORARY: WP-26 not implemented — no structural FHIR checks.
  }

  validateDiagnoses(_payload: Record<string, unknown>[]): void {
    // TEMPORARY: WP-26 not implemented.
  }

  validateServiceLines(_payload: Record<string, unknown>[]): void {
    // TEMPORARY: WP-26 not implemented.
  }
}
