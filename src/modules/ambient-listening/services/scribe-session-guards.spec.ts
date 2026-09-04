import { BadRequestException, ConflictException } from '@nestjs/common';
import { EligibilityOutcome } from '@prisma/client';
import {
  assertConsentReference,
  assertEncounterOpenForScribe,
  assertNoActiveScribeSession,
  assertVisitEligibleForScribe,
} from './scribe-session-guards';

describe('scribe-session-guards (WP-28)', () => {
  it('allows open encounters', () => {
    expect(() => assertEncounterOpenForScribe(null)).not.toThrow();
  });

  it('rejects attested encounters', () => {
    expect(() => assertEncounterOpenForScribe(new Date())).toThrow(
      BadRequestException,
    );
  });

  it('allows Eligible and Bypassed visits', () => {
    expect(() =>
      assertVisitEligibleForScribe({ eligibilityState: EligibilityOutcome.Eligible }),
    ).not.toThrow();
    expect(() =>
      assertVisitEligibleForScribe({ eligibilityState: EligibilityOutcome.Bypassed }),
    ).not.toThrow();
  });

  it('rejects pending eligibility', () => {
    expect(() =>
      assertVisitEligibleForScribe({ eligibilityState: EligibilityOutcome.Pending }),
    ).toThrow(BadRequestException);
  });

  it('rejects missing visit linkage', () => {
    expect(() => assertVisitEligibleForScribe(null)).toThrow(BadRequestException);
  });

  it('rejects concurrent ACTIVE session', () => {
    expect(() =>
      assertNoActiveScribeSession({ id: 's1', status: 'ACTIVE' }),
    ).toThrow(ConflictException);
  });

  it('requires consent reference', () => {
    expect(() => assertConsentReference('')).toThrow(BadRequestException);
    expect(() => assertConsentReference('consent-ref-1')).not.toThrow();
  });
});
