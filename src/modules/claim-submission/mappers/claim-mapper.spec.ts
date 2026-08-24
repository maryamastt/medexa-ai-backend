import { DiagnosisType } from '@prisma/client';
import { caseToFhirClaim } from '../mappers/claim-mapper';
import { validateClaim } from '../validation/claim-validator';

describe('claim-mapper + validator (WP-71)', () => {
  const caseRow = {
    id: 'case-9',
    caseRef: 'CASE-CS-9',
    tenantId: '11111111-1111-1111-1111-111111111111',
    createdAt: new Date('2026-01-01'),
    payer: { payerCode: 'PAYER-CS', name: 'Test Payer' },
    patient: { id: 'patient-1' },
    coverage: { id: 'cov-1', memberId: 'MEM-1' },
    diagnoses: [
      {
        id: 'dx-1',
        ordinal: 1,
        type: DiagnosisType.Principal,
        code: 'J02.9',
        description: 'Pharyngitis',
      },
    ],
    serviceLines: [
      {
        id: 'sl-1',
        code: '99213',
        description: 'Office visit',
        quantity: { toString: () => '1' },
        netAed: { toString: () => '150' },
        codeSystem: 'CPT',
      },
    ],
  };

  it('build_canonical_claim returns WP-41 valid claim shape', () => {
    const claim = caseToFhirClaim(caseRow);
    expect(claim.resourceType).toBe('Claim');
    expect(claim.use).toBe('claim');
    expect((claim.item as unknown[]).length).toBe(1);
    expect(validateClaim(claim)).toEqual([]);
  });

  it('validation fails without diagnosis (claim-2)', () => {
    const claim = caseToFhirClaim({ ...caseRow, diagnoses: [] });
    expect(validateClaim(claim).some((e) => e.code === 'claim-2')).toBe(true);
  });

  it('validation fails without items (claim-3)', () => {
    const claim = caseToFhirClaim({ ...caseRow, serviceLines: [] });
    expect(validateClaim(claim).some((e) => e.code === 'claim-3')).toBe(true);
  });
});
