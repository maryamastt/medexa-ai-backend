import type {
  EligibilityBenefitSnapshot,
} from "../domain/eligibility.types.js";


export interface BenefitRepository {
  getBenefits(
    memberId: string,
    serviceCode: string
  ): Promise<EligibilityBenefitSnapshot[]>;
}