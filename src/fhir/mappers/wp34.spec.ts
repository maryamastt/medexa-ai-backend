import {
  coverageToEligibilityRequest,
  coverageToEligibilityResponse,
} from './coverage-eligibility.mapper';
import { validateResource, validateOrRaise } from '../validators/fhir-validator';
import { TENANT_ID_EXTENSION } from '../constants/code-systems';

describe('WP-34 CoverageEligibility FHIR mappers', () => {
  const tenantId = '11111111-1111-1111-1111-111111111111';
  const coverage = {
    id: 'cov-34',
    tenantId,
    patientId: 'pat-34',
    memberId: 'MEM-34',
    status: 'ACTIVE',
    networkStatus: 'IN_NETWORK',
    planName: 'Gold',
    effectiveFrom: new Date('2026-01-01'),
    effectiveTo: new Date('2026-12-31'),
    deductibleAed: { toString: () => '500' },
    deductibleRemainingAed: { toString: () => '200' },
    referralRequired: false,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-02T00:00:00.000Z'),
    payer: { payerCode: 'INS-1', name: 'Insurer One' },
    patient: { id: 'pat-34' },
  };

  it('maps Coverage → CoverageEligibilityRequest and passes WP-41', () => {
    const fhir = coverageToEligibilityRequest(coverage);
    expect(fhir.resourceType).toBe('CoverageEligibilityRequest');
    expect(fhir.status).toBe('active');
    expect((fhir.purpose as string[])).toEqual(
      expect.arrayContaining(['benefits', 'validation']),
    );
    expect((fhir.insurance as Array<{ focal?: boolean }>).some((i) => i.focal)).toBe(
      true,
    );
    const tenantExt = (
      fhir.extension as Array<{ url?: string; valueIdentifier?: { value?: string } }>
    ).find((e) => e.url === TENANT_ID_EXTENSION || e.url?.includes('tenant-id'));
    expect(tenantExt?.valueIdentifier?.value).toBe(tenantId);
    expect(validateResource(fhir, 'CoverageEligibilityRequest').errors).toEqual([]);
    validateOrRaise(fhir, 'CoverageEligibilityRequest');
  });

  it('maps Coverage → CoverageEligibilityResponse and passes WP-41', () => {
    const fhir = coverageToEligibilityResponse(coverage);
    expect(fhir.resourceType).toBe('CoverageEligibilityResponse');
    expect(fhir.outcome).toBe('complete');
    expect(fhir.disposition).toBe('ELIGIBLE');
    expect((fhir.insurance as unknown[]).length).toBe(1);
    expect(
      (
        fhir.extension as Array<{ url?: string; valueIdentifier?: { value?: string } }>
      ).some(
        (e) =>
          e.valueIdentifier?.value === tenantId ||
          e.url === TENANT_ID_EXTENSION ||
          e.url?.includes('tenant-id'),
      ),
    ).toBe(true);
    expect(validateResource(fhir, 'CoverageEligibilityResponse').valid).toBe(true);
  });

  it('rejects request without focal insurance (cer-1)', () => {
    const fhir = coverageToEligibilityRequest(coverage);
    delete (fhir as { insurance?: unknown }).insurance;
    expect(
      validateResource(fhir, 'CoverageEligibilityRequest').errors.some(
        (e) => e.code === 'cer-1' || e.code === 'structure-required',
      ),
    ).toBe(true);
  });
});
