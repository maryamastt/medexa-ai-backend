import type { AgentRecommendation, RuleCitation } from './api-objects';

/**
 * Eligibility → Pre-Auth handoff (SOW / HLD).
 *
 * Big-4 principle: deterministic eligibility outcome + order identity travel as
 * typed fields. Claude may draft narrative later; it does not invent this DTO.
 */
export interface EligibilityPreauthHandoff {
  tenantId: string;
  visitId: string;
  caseId?: string | null;
  eligibilityCheckId: string;
  /** CPT / service code that may need PA. */
  serviceCode: string;
  serviceOrderId?: string | null;
  authRequired: boolean | null;
  readinessScore: number;
  networkStatus?: string;
  missingInformation: string[];
  /** Rule citations that drove authRequired / readiness. */
  citations: RuleCitation[];
  /** Optional advisory from eligibility agent — not authoritative alone. */
  recommendation?: AgentRecommendation;
  handedOffAt: string;
}

export function buildEligibilityPreauthHandoff(
  input: Omit<EligibilityPreauthHandoff, 'handedOffAt'> & { handedOffAt?: string },
): EligibilityPreauthHandoff {
  return {
    ...input,
    missingInformation: input.missingInformation ?? [],
    citations: input.citations ?? [],
    handedOffAt: input.handedOffAt ?? new Date().toISOString(),
  };
}
