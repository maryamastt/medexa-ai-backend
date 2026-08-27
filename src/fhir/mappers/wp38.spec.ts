import { reconciliationToExplanationOfBenefit } from './explanation-of-benefit.mapper';
import { validateResource, validateOrRaise } from '../validators/fhir-validator';

describe('WP-38 ExplanationOfBenefit FHIR mapper', () => {
  const tenantId = '33333333-3333-3333-3333-333333333333';
  const recon = {
    id: 'recon-38',
    tenantId,
    caseId: 'case-38',
    claimId: 'CLAIM-38',
    billedAed: { toString: () => '1000' },
    paidAed: { toString: () => '800' },
    varianceAed: { toString: () => '200' },
    status: 'PARTIAL',
    postedAt: new Date('2026-03-01T12:00:00.000Z'),
    createdAt: new Date('2026-03-01T10:00:00.000Z'),
    updatedAt: new Date('2026-03-01T12:00:00.000Z'),
    payer: { payerCode: 'P38', name: 'Payer 38' },
    patientId: 'pat-38',
    coverageId: 'cov-38',
    remittance: {
      id: 'rem-38',
      paymentReference: 'PAY-38',
      transactionReference: 'TX-38',
      dateSettlement: new Date('2026-03-01'),
      claimSubmissionId: 'sub-38',
      lines: [
        {
          id: 'rl-1',
          activityId: 'ACT-1',
          code: '99213',
          netAed: { toString: () => '500' },
          paymentAmountAed: { toString: () => '400' },
          varianceAed: { toString: () => '100' },
          denialCodeId: 'D01',
          status: 'PARTIAL',
          adjustmentReason: 'Contractual adjustment',
        },
        {
          id: 'rl-2',
          activityId: 'ACT-2',
          code: '87070',
          netAed: { toString: () => '500' },
          paymentAmountAed: { toString: () => '400' },
          varianceAed: { toString: () => '100' },
          denialCodeId: null,
          status: 'PAID',
          adjustmentReason: null,
        },
      ],
    },
  };

  it('maps Reconciliation + remittance lines → EOB and passes WP-41', () => {
    const fhir = reconciliationToExplanationOfBenefit(recon);
    expect(fhir.resourceType).toBe('ExplanationOfBenefit');
    expect(fhir.outcome).toBe('partial');
    expect((fhir.item as unknown[]).length).toBe(2);
    expect((fhir.total as unknown[]).length).toBe(3);
    expect((fhir.payment as { identifier?: { value?: string } })?.identifier?.value).toBe(
      'PAY-38',
    );
    const firstAdj = (fhir.item as Array<{ adjudication?: unknown[] }>)[0]?.adjudication;
    expect(firstAdj?.length).toBeGreaterThanOrEqual(3);
    expect(
      (fhir.extension as Array<{ valueIdentifier?: { value?: string } }>).some(
        (e) => e.valueIdentifier?.value === tenantId,
      ),
    ).toBe(true);
    expect(validateResource(fhir, 'ExplanationOfBenefit').errors).toEqual([]);
    validateOrRaise(fhir, 'ExplanationOfBenefit');
  });

  it('falls back to claim-level item when remittance lines missing', () => {
    const fhir = reconciliationToExplanationOfBenefit({
      ...recon,
      remittance: null,
      status: 'MATCHED',
    });
    expect((fhir.item as unknown[]).length).toBe(1);
    expect(fhir.outcome).toBe('complete');
    expect(validateResource(fhir, 'ExplanationOfBenefit').valid).toBe(true);
  });

  it('rejects EOB without items (eob-1)', () => {
    const fhir = reconciliationToExplanationOfBenefit(recon);
    (fhir as { item?: unknown }).item = [];
    expect(
      validateResource(fhir, 'ExplanationOfBenefit').errors.some(
        (e) => e.code === 'eob-1',
      ),
    ).toBe(true);
  });
});
