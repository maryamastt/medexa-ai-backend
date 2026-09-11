export enum EligibilityOutcome {
  ELIGIBLE = 'ELIGIBLE',
  NOT_ELIGIBLE = 'NOT_ELIGIBLE',
  AMBIGUOUS = 'AMBIGUOUS',
  PENDING = 'PENDING',
  BYPASSED = 'BYPASSED',
}

export enum EligibilityCheckType {
  MEMBERSHIP_ACTIVE = 'MEMBERSHIP_ACTIVE',
  COVERAGE_VALID_ON_SERVICE_DATE = 'COVERAGE_VALID_ON_SERVICE_DATE',
  DEMOGRAPHIC_MATCH = 'DEMOGRAPHIC_MATCH',
  PROCEDURE_COVERED = 'PROCEDURE_COVERED',
}

export enum EligibilityCheckResult {
  PASS = 'PASS',
  FAIL = 'FAIL',
  PENDING = 'PENDING',
  AMBIGUOUS = 'AMBIGUOUS',
}

export enum EligibilityProcessingStatus {
  DRAFT = 'DRAFT',
  CHECKING = 'CHECKING',
  COMPLETED = 'COMPLETED',
  AMBIGUOUS = 'AMBIGUOUS',
  FAILED = 'FAILED',
}

export enum VisitType {
  SCHEDULED = 'SCHEDULED',
  WALK_IN = 'WALK_IN',
  EMERGENCY = 'EMERGENCY',
  REFERRAL = 'REFERRAL',
}

export enum NetworkStatus {
  IN_NETWORK = 'In-network',
  OUT_OF_NETWORK = 'Out-of-network',
  UNKNOWN = 'Unknown',
}

export const ELIGIBILITY_CHECK_TYPES = Object.values(EligibilityCheckType);

export function canProceed(outcome: EligibilityOutcome | string): boolean {
  const value = String(outcome);
  return (
    value === EligibilityOutcome.ELIGIBLE ||
    value === EligibilityOutcome.BYPASSED
  );
}

export interface EligibilityCheckDecision {
  type: EligibilityCheckType;
  result: EligibilityCheckResult;
  rule: string;
  evidence: Record<string, unknown>;
  failureReason: string | null;
}

export interface EligibilityRuleCitation {
  ruleId: string;
  source: 'MEDEXA' | 'LEARNED' | 'BRVR' | 'REGULATORY' | 'INPATIENT';
  text?: string;
}

export interface EligibilityAgentRecommendation {
  agentId: string;
  action: 'PROCEED' | 'HOLD' | 'ESCALATE';
  confidence: number;
  rationale: string;
  citations: EligibilityRuleCitation[];
}

export interface EligibilityScoreFactor {
  check: EligibilityCheckType;
  result: EligibilityCheckResult;
  weight: number;
}

export interface RetryMetadata {
  attempt: number;
  backoffSeconds: number;
  nextRetryAt: string;
  errorCode: string | null;
}

export interface AuthenticatedUser {
  id: string;
  email: string;
  tenant: { id: string; name: string; slug: string };
  role: { id?: string; name?: string };
  permissions: string[];
}
