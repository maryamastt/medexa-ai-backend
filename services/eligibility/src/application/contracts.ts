import type {
  EligibilityOutcome,
  EligibilityBenefitSnapshot,
} from "../domain/eligibility.types.js";


export interface EligibilityRequest {
  tenantId: string;

  patient: {
    id: string;
    dateOfBirth?: string;
    gender?: string;
    fullName?: string;
  };

  coverage: {
    memberId: string;
    payerId: string;
  };

  service: {
    code: string;
    date: string;
    description?: string;
  };
}


export interface EligibilityScoreBreakdown {
  membershipActive: number;
  coverageValid: number;
  demographicMatch: number;
  procedureCovered: number;
  total: number;
}


export interface EligibilityResponse {
  outcome: EligibilityOutcome;

  score: EligibilityScoreBreakdown;

  benefits: EligibilityBenefitSnapshot[];

  audit: {
    checkedAt: string;
  };
}


export interface EligibilityUseCase {
  execute(
    request: EligibilityRequest
  ): Promise<EligibilityResponse>;
}