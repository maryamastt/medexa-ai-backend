import { Injectable } from '@nestjs/common';

/**
 * WP-26 port — FHIR structural validation of encounter payloads.
 * TEMPORARY stub: accepts all structurally-shaped payloads until WP-26 lands.
 */
export abstract class FhirStructuralValidator {
  abstract validateEncounterCreate(
    payload: Record<string, unknown>,
    context?: FhirIngestionContext,
  ): Promise<void>;
  abstract validateDiagnoses(
    payload: Record<string, unknown>[],
    context?: FhirIngestionContext,
  ): Promise<void>;
  abstract validateServiceLines(
    payload: Record<string, unknown>[],
    context?: FhirIngestionContext,
  ): Promise<void>;
}

export type FhirIngestionContext = {
  tenantId: string;
  actor: string;
  source: string;
  encounterId?: string;
};

@Injectable()
export class StubFhirStructuralValidator extends FhirStructuralValidator {
  async validateEncounterCreate(_payload: Record<string, unknown>): Promise<void> {
    // TEMPORARY: WP-26 not implemented — no structural FHIR checks.
  }

  async validateDiagnoses(_payload: Record<string, unknown>[]): Promise<void> {
    // TEMPORARY: WP-26 not implemented.
  }

  async validateServiceLines(_payload: Record<string, unknown>[]): Promise<void> {
    // TEMPORARY: WP-26 not implemented.
  }
}
