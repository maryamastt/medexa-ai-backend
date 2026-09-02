import { preauthToClaimResponse } from '../../../fhir/mappers/preauth-claim-response.mapper';

describe('preauthToClaimResponse (WP-68)', () => {
  it('builds a draft ClaimResponse with per-line authDecision', () => {
    const cr = preauthToClaimResponse({
      tenantId: '11111111-1111-4111-8111-111111111111',
      authorizationRequestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      serviceOrderId: 'c3a749a1-41dc-456e-a8d9-134f0a958a1b',
      caseId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      claimRef: 'CLM-PA-A',
      patientId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      payerCode: 'DAMAN',
      payerName: 'Daman',
      requirement: 'Required',
      policyRef: 'DEMO-DAMAN-70551-REQUIRED',
      decisionCode: 'BLOCKED_MISSING_INFORMATION',
      reviewStatus: 'Pending',
      payerDecision: 'Pending',
      readinessScore: 42,
      necessityNarrative: 'MRI indicated for persistent headache.',
      citedRule: 'PA-MRI-01',
      lines: [
        {
          sequence: 1,
          code: '70551',
          description: 'MRI brain',
          authDecision: 'Pending',
        },
      ],
    });

    expect(cr.resourceType).toBe('ClaimResponse');
    expect(cr.use).toBe('preauthorization');
    expect(cr.status).toBe('draft');
    expect(cr.item).toHaveLength(1);
    expect((cr.item as Array<{ extension?: Array<{ valueCode?: string }> }>)[0].extension?.[0].valueCode).toBe(
      'Pending',
    );
  });
});
