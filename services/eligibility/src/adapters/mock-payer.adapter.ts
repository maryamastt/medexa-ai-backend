import type {
  PayerAdapter,
} from "../ports/payer.adapter.js";

import type {
  PayerEligibilityResult,
} from "../domain/eligibility.types.js";


export class MockPayerAdapter implements PayerAdapter {

  async checkEligibility(
    memberId: string,
    serviceCode: string,
  ): Promise<PayerEligibilityResult> {

    return {
      status: "SUCCESS",

      referenceId: `MOCK-${memberId}`,

      records: [
        {
          membershipActive: true,

          coverageEffectiveFrom: "2026-01-01",

          coverageEffectiveTo: "2026-12-31",

          fullName: "Synthetic Eligibility Patient",

          dateOfBirth: "1991-01-01",

          gender: "MALE",

          coveredServices: [
            serviceCode,
            "99213",
            "70551",
          ],

          benefitDetails: {
            covered: true,
            auth_required: false,
            referral_required: false,
            copay_amount: 20,
            coinsurance_percentage: 10,
            annual_limit: 5000,
            remaining_amount: 4500,
            source_reference: `MOCK-${memberId}`,
          },
        },
      ],
    };
  }
}