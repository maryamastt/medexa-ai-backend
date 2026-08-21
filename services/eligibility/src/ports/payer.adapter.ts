import type {
  PayerEligibilityResult,
} from "../domain/eligibility.types.js";


export interface PayerAdapter {

  checkEligibility(
    memberId: string,
    serviceCode: string
  ): Promise<PayerEligibilityResult>;

}