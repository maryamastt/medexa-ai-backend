import { EligibilityOutcome as PrismaEligibilityOutcome } from '@prisma/client';
import { EligibilityOutcome as ApiEligibilityOutcome } from '../eligibility.types';

/**
 * Dual-store outcome map.
 *
 * EligibilityCheck.outcome (TypeORM / API) uses SCREAMING_SNAKE.
 * Prisma Visit.eligibilityState (claim gate source of truth) uses PascalCase enum.
 */
const API_TO_PRISMA: Record<string, PrismaEligibilityOutcome> = {
  ELIGIBLE: PrismaEligibilityOutcome.Eligible,
  NOT_ELIGIBLE: PrismaEligibilityOutcome.NotEligible,
  AMBIGUOUS: PrismaEligibilityOutcome.Ambiguous,
  PENDING: PrismaEligibilityOutcome.Pending,
  BYPASSED: PrismaEligibilityOutcome.Bypassed,
  Eligible: PrismaEligibilityOutcome.Eligible,
  NotEligible: PrismaEligibilityOutcome.NotEligible,
  Ambiguous: PrismaEligibilityOutcome.Ambiguous,
  Pending: PrismaEligibilityOutcome.Pending,
  Bypassed: PrismaEligibilityOutcome.Bypassed,
};

const PRISMA_TO_API: Record<string, ApiEligibilityOutcome> = {
  Eligible: ApiEligibilityOutcome.ELIGIBLE,
  NotEligible: ApiEligibilityOutcome.NOT_ELIGIBLE,
  Ambiguous: ApiEligibilityOutcome.AMBIGUOUS,
  Pending: ApiEligibilityOutcome.PENDING,
  Bypassed: ApiEligibilityOutcome.BYPASSED,
  ELIGIBLE: ApiEligibilityOutcome.ELIGIBLE,
  NOT_ELIGIBLE: ApiEligibilityOutcome.NOT_ELIGIBLE,
  AMBIGUOUS: ApiEligibilityOutcome.AMBIGUOUS,
  PENDING: ApiEligibilityOutcome.PENDING,
  BYPASSED: ApiEligibilityOutcome.BYPASSED,
};

export function persistVisitEligibilityState(outcome: string): string {
  return toPrismaVisitEligibilityState(outcome);
}

export function toPrismaVisitEligibilityState(
  outcome: string,
): PrismaEligibilityOutcome {
  const mapped = API_TO_PRISMA[outcome];
  if (!mapped) {
    throw new Error(`Unknown eligibility outcome for Prisma Visit sync: ${outcome}`);
  }
  return mapped;
}

export function toApiEligibilityOutcome(outcome: string): ApiEligibilityOutcome {
  const mapped = PRISMA_TO_API[outcome];
  if (!mapped) {
    throw new Error(`Unknown eligibility outcome for API mapping: ${outcome}`);
  }
  return mapped;
}

export function isPassingEligibilityState(state: string | null | undefined): boolean {
  if (!state) return false;
  if (!(state in PRISMA_TO_API) && !(state in API_TO_PRISMA)) return false;
  const api = toApiEligibilityOutcome(state);
  return (
    api === ApiEligibilityOutcome.ELIGIBLE ||
    api === ApiEligibilityOutcome.BYPASSED
  );
}
