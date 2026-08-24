import { EdchPayerAdapter } from './edch-payer.adapter';
import { MockPayerAdapter, MOCK_SCENARIOS } from './mock-payer.adapter';
import { PayerLookupPayload } from './payer-adapter';

describe('Eligibility payer adapters', () => {
  const mock = new MockPayerAdapter();

  it('ports every Django mock scenario vocabulary entry', () => {
    expect([...MOCK_SCENARIOS].sort()).toEqual([
      'auth_required', 'demographic_mismatch', 'eligible', 'expired_coverage', 'inactive_member',
      'missing_benefit_value', 'multiple_records', 'partial_demographics', 'payer_failure',
      'procedure_not_covered', 'timeout',
    ]);
  });

  it.each([
    ['eligible', 'SUCCESS', 1], ['inactive_member', 'SUCCESS', 1],
    ['expired_coverage', 'SUCCESS', 1], ['procedure_not_covered', 'SUCCESS', 1],
    ['demographic_mismatch', 'SUCCESS', 1], ['multiple_records', 'SUCCESS', 2],
    ['timeout', 'TIMEOUT', 0], ['payer_failure', 'FAILED', 0],
    ['partial_demographics', 'SUCCESS', 1], ['missing_benefit_value', 'SUCCESS', 1],
    ['auth_required', 'SUCCESS', 1],
  ])('%s is deterministic', async (scenario, status, count) => {
    const result = await mock.lookup(payload(), '12345678-abcd', scenario);
    expect(result.status).toBe(status);
    expect(result.records).toHaveLength(count);
    expect(result.referenceId).toBe('MOCK-PAYER-12345678');
  });

  it('preserves null benefit values and auth flags', async () => {
    const missing = await mock.lookup(payload(), 'request-1', 'missing_benefit_value');
    expect(missing.records[0].benefitDetails.deductibleRemainingAmount).toBeNull();
    expect(missing.records[0].benefitDetails.uncertainFields).toEqual(['deductibleRemaining', 'annualRemaining']);
    const auth = await mock.lookup(payload(), 'request-2', 'auth_required');
    expect(auth.records[0].benefitDetails.authRequired).toBe(true);
  });

  it('EDCH starts pending without fabricating records or making a live call', async () => {
    const result = await new EdchPayerAdapter().lookup(payload(), 'request-1');
    expect(result).toMatchObject({ status: 'PENDING', records: [], errorCode: 'EDCH_PENDING', referenceId: 'EDCH-request-1' });
  });
});

function payload(): PayerLookupPayload {
  return {
    patient: { fullName: 'Synthetic Patient', emiratesId: 'synthetic', dateOfBirth: '1990-01-01', gender: 'Male' },
    insurance: {
      payerId: 'payer', memberId: 'member', policyNumber: 'policy', networkId: 'Unknown',
      effectiveDate: '2026-01-01', expiryDate: '2026-12-31', deductibleAmount: null,
      deductibleRemainingAmount: null, referralRequired: null,
    },
    dateOfService: '2026-08-24', services: ['99213'],
  };
}
