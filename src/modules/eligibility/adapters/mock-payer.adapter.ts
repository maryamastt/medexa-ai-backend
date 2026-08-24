import { Injectable } from '@nestjs/common';
import { PayerAdapter, PayerEligibilityRecord, PayerLookupPayload, PayerResult } from './payer-adapter';

export const MOCK_SCENARIOS = new Set([
  'eligible', 'inactive_member', 'expired_coverage', 'procedure_not_covered',
  'demographic_mismatch', 'multiple_records', 'timeout', 'payer_failure',
  'partial_demographics', 'missing_benefit_value', 'auth_required',
]);

@Injectable()
export class MockPayerAdapter implements PayerAdapter {
  async lookup(payload: PayerLookupPayload, requestId: string, scenario = 'eligible'): Promise<PayerResult> {
    const referenceId = `MOCK-PAYER-${requestId.slice(0, 8).toUpperCase()}`;
    if (scenario === 'timeout') {
      return { records: [], status: 'TIMEOUT', referenceId, errorCode: 'PAYER_TIMEOUT', errorMessage: 'The payer did not respond in time.' };
    }
    if (scenario === 'payer_failure') {
      return { records: [], status: 'FAILED', referenceId, errorCode: 'PAYER_UNAVAILABLE', errorMessage: 'The payer is temporarily unavailable.' };
    }
    const record: PayerEligibilityRecord = {
      fullName: payload.patient.fullName,
      emiratesId: payload.patient.emiratesId,
      dateOfBirth: payload.patient.dateOfBirth,
      gender: payload.patient.gender,
      payerId: payload.insurance.payerId,
      memberId: payload.insurance.memberId,
      policyNumber: payload.insurance.policyNumber,
      networkId: payload.insurance.networkId,
      membershipActive: true,
      coverageEffectiveFrom: payload.insurance.effectiveDate,
      coverageEffectiveTo: payload.insurance.expiryDate,
      coveredServices: [...payload.services],
      benefitDetails: {
        covered: true, copayAmount: '50.00', coinsurancePercentage: '20.00',
        deductibleAmount: payload.insurance.deductibleAmount,
        deductibleRemainingAmount: payload.insurance.deductibleRemainingAmount,
        annualLimit: '25000.00', remainingAmount: '18000.00', authRequired: false,
        referralRequired: payload.insurance.referralRequired, currency: 'AED',
        sourceReference: 'MOCK-BENEFIT-RULE',
      },
    };
    if (scenario === 'inactive_member') record.membershipActive = false;
    if (scenario === 'expired_coverage') record.coverageEffectiveTo = previousDate(payload.dateOfService);
    if (scenario === 'procedure_not_covered') {
      record.coveredServices = [];
      record.benefitDetails.covered = false;
    }
    if (scenario === 'demographic_mismatch') record.fullName = 'Different Payer Record Name';
    if (scenario === 'partial_demographics') record.gender = null;
    if (scenario === 'missing_benefit_value') {
      record.benefitDetails.deductibleRemainingAmount = null;
      record.benefitDetails.remainingAmount = null;
      record.benefitDetails.uncertainFields = ['deductibleRemaining', 'annualRemaining'];
    }
    if (scenario === 'auth_required') record.benefitDetails.authRequired = true;
    if (scenario === 'multiple_records') {
      return {
        records: [record, { ...record, fullName: 'Second Possible Payer Record', policyNumber: `${record.policyNumber}-ALT` }],
        status: 'SUCCESS', referenceId, errorCode: null, errorMessage: null,
      };
    }
    return { records: [record], status: 'SUCCESS', referenceId, errorCode: null, errorMessage: null };
  }
}

function previousDate(value: string): string {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}
