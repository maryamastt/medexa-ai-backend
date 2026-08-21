export const ELIGIBILITY_CHECK_TYPES = [
  "MEMBERSHIP_ACTIVE",
  "COVERAGE_VALID_ON_SERVICE_DATE",
  "DEMOGRAPHIC_MATCH",
  "PROCEDURE_COVERED",
] as const;

export type EligibilityCheckType = (typeof ELIGIBILITY_CHECK_TYPES)[number];

export const ELIGIBILITY_CHECK_RESULTS = ["PASS", "FAIL", "AMBIGUOUS", "PENDING"] as const;
export type EligibilityCheckResult = (typeof ELIGIBILITY_CHECK_RESULTS)[number];

export const ELIGIBILITY_OUTCOMES = [
  "ELIGIBLE",
  "NOT_ELIGIBLE",
  "AMBIGUOUS",
  "PENDING",
  "BYPASSED",
] as const;
export type EligibilityOutcome = (typeof ELIGIBILITY_OUTCOMES)[number];

export interface EligibilityCheck {
  type: EligibilityCheckType;
  result: EligibilityCheckResult;
  rule: string;
  evidence: Record<string, unknown>;
  failureReason: string;
}

export interface PatientEligibilityContext {
  fullName: string;
  dateOfBirth: string | null;
  gender: string | null;
}

export interface VisitEligibilityContext {
  registeredOn: string;
  requestedCptCode: string;
  patient: PatientEligibilityContext;
}

export interface PayerBenefitDetails {
  covered?: unknown;
  auth_required?: boolean | null;
  referral_required?: boolean | null;
  deductible_amount?: string | number | null;
  deductible_remaining_amount?: string | number | null;
  copay_amount?: string | number | null;
  coinsurance_percentage?: string | number | null;
  annual_limit?: string | number | null;
  remaining_amount?: string | number | null;
  source_reference?: string | null;
  uncertain_fields?: string[] | null;
  [key: string]: unknown;
}

export interface PayerEligibilityRecord {
  membershipActive: boolean;
  coverageEffectiveFrom: string | null;
  coverageEffectiveTo: string | null;
  fullName: string;
  dateOfBirth: string | null;
  gender: string | null;
  coveredServices: readonly string[];
  benefitDetails: PayerBenefitDetails;
}

export interface PayerEligibilityResult {
  status: string;
  records: readonly PayerEligibilityRecord[];
  errorMessage?: string | null;
  errorCode?: string | null;
  referenceId?: string | null;
}

export interface ReadinessFactor {
  check: EligibilityCheckType;
  result: EligibilityCheckResult;
  weight: number;
}

export interface ReadinessScore {
  score: number;
  factors: ReadinessFactor[];
}

export interface EligibilityEvaluation {
  checks: EligibilityCheck[];
  outcome: Exclude<EligibilityOutcome, "BYPASSED">;
  readiness: ReadinessScore;
}

export interface EligibilityBenefitSnapshot {
  category: string;
  covered: boolean;
  copayAed: string | number | null;
  coinsurancePct: string | number | null;
  limitAed: string | number | null;
  remainingAed: string | number | null;
  note: string;
  sourceReference: string;
}

export interface EligibilityResultContract {
  id: string;
  visitId: string;
  outcome: EligibilityOutcome;
  processingStatus: string;
  readinessScore: number;
  scoreFactors: ReadinessFactor[];
  confidenceScore: number;
  verificationMethod: string;
  payerStatedReason: string | null;
  network: string;
  coverageInForce: {from: string | null; to: string | null};
  deductible: {amount: string | number | null; remainingAmount: string | number | null; currency: "AED"};
  authRequired: boolean | null;
  referralRequired: boolean | null;
  uncertainFields: string[];
  explanation: string;
  advisoryContext: Record<string, unknown>;
  checks: Array<{
    type: EligibilityCheckType;
    result: EligibilityCheckResult;
    rule: string;
    evidence: Record<string, unknown>;
    failureReason: string | null;
  }>;
  candidates: Array<{id: string; reference: string; label: string; metadata: Record<string, unknown>}>;
  retry: Record<string, unknown> | null;
  fhir: Record<string, unknown>;
  requestedAt: string | null;
  completedAt: string | null;
}

export type EligibilityOperationContract = EligibilityResultContract & {idempotentReplay: boolean};
