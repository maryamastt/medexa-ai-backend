import { BadRequestException, ConflictException } from '@nestjs/common';
import { isPassingEligibilityState } from '../../eligibility/services/eligibility-outcome-sync';
import { ScribeSessionStatus } from '../ambient-listening.enums';

export function assertEncounterOpenForScribe(attestedAt: Date | null | undefined): void {
  if (attestedAt) {
    throw new BadRequestException(
      'Cannot start scribe session on an attested encounter',
    );
  }
}

export function assertVisitEligibleForScribe(
  visit: { eligibilityState: string } | null | undefined,
): void {
  if (!visit) {
    throw new BadRequestException(
      'Encounter is not linked to a visit; eligibility cannot be verified',
    );
  }
  if (!isPassingEligibilityState(visit.eligibilityState)) {
    throw new BadRequestException(
      `Visit eligibility must be Eligible or Bypassed (current: ${visit.eligibilityState})`,
    );
  }
}

export function assertNoActiveScribeSession(
  existing: { id: string; status: string } | null | undefined,
): void {
  if (existing?.status === ScribeSessionStatus.ACTIVE) {
    throw new ConflictException(
      'An active scribe session already exists for this encounter',
    );
  }
}

export function assertConsentReference(consentReference: string | undefined): void {
  if (!consentReference?.trim()) {
    throw new BadRequestException(
      'consentReference is required before recording (WP-161)',
    );
  }
}
