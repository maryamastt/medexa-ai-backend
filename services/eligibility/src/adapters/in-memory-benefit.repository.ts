import type {
  BenefitRepository,
} from "../ports/benefit.repository.js";

import type {
  EligibilityBenefitSnapshot,
} from "../domain/eligibility.types.js";


export class InMemoryBenefitRepository
  implements BenefitRepository {


  async getBenefits(
    memberId: string,
    serviceCode: string,
  ): Promise<EligibilityBenefitSnapshot[]> {

    return [
      {
        category: serviceCode,
        covered: true,
        copayAed: 20,
        coinsurancePct: 10,
        limitAed: 5000,
        remainingAed: 4500,
        note: "Mock benefit snapshot",
        sourceReference: `MOCK-${memberId}`,
      },
    ];
  }
}