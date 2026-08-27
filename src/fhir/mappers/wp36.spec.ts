import { ClaimSubmissionStatus, ScrubSeverity } from '@prisma/client';
import { claimSubmissionToClaimResponse } from './claim-response.mapper';
import { validateResource, validateOrRaise } from '../validators/fhir-validator';

describe('WP-36 ClaimResponse FHIR mapper', () => {
  const tenantId = '22222222-2222-2222-2222-222222222222';
  const submission = {
    id: 'sub-36',
    tenantId,
    caseId: 'case-36',
    claimId: 'CLAIM-36',
    status: ClaimSubmissionStatus.Rejected,
    grossAed: { toString: () => '1000' },
    patientShareAed: { toString: () => '50' },
    netAed: { toString: () => '950' },
    submittedAt: new Date('2026-02-01T10:00:00.000Z'),
    acknowledgedAt: new Date('2026-02-01T11:00:00.000Z'),
    createdAt: new Date('2026-02-01T09:00:00.000Z'),
    updatedAt: new Date('2026-02-01T11:00:00.000Z'),
    payer: { payerCode: 'P36', name: 'Payer 36' },
    patientId: 'pat-36',
    scrubFindings: [
      {
        id: 'sf-1',
        brvrRuleId: 'VR-001',
        object: 'Claim',
        element: 'Diagnosis',
        message: 'Missing principal diagnosis',
        severity: ScrubSeverity.Blocker,
        fix: 'Add principal DX',
      },
    ],
  };

  it('maps ClaimSubmission + findings → ClaimResponse and passes WP-41', () => {
    const fhir = claimSubmissionToClaimResponse(submission);
    expect(fhir.resourceType).toBe('ClaimResponse');
    expect(fhir.outcome).toBe('error');
    expect(fhir.disposition).toBe('Rejected');
    expect((fhir.error as unknown[]).length).toBe(1);
    expect((fhir.processNote as Array<{ text?: string }>)[0]?.text).toContain(
      'Missing principal diagnosis',
    );
    expect(
      (fhir.extension as Array<{ valueIdentifier?: { value?: string } }>).some(
        (e) => e.valueIdentifier?.value === tenantId,
      ),
    ).toBe(true);
    expect(validateResource(fhir, 'ClaimResponse').errors).toEqual([]);
    validateOrRaise(fhir, 'ClaimResponse');
  });

  it('maps acknowledged submission without errors', () => {
    const fhir = claimSubmissionToClaimResponse({
      ...submission,
      status: ClaimSubmissionStatus.Acknowledged,
      scrubFindings: [],
    });
    expect(fhir.outcome).toBe('complete');
    expect(fhir.error).toBeUndefined();
    expect(validateResource(fhir, 'ClaimResponse').valid).toBe(true);
  });

  it('rejects invalid outcome (cr-1)', () => {
    const fhir = claimSubmissionToClaimResponse(submission);
    (fhir as { outcome: string }).outcome = 'not-a-valid-outcome';
    expect(
      validateResource(fhir, 'ClaimResponse').errors.some((e) => e.code === 'cr-1'),
    ).toBe(true);
  });
});
