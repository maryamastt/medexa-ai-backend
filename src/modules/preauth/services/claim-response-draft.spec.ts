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

/**
 * The draft and the payer's answer are different documents that share a FHIR
 * resource type. §5.6 gives `.../response` to the second and requires a 404
 * while none exists; this module served the first there and never 404'd, so a
 * conforming client could read an agent recommendation as a payer commitment —
 * and act on it by releasing a service whose cost is then already incurred.
 */
describe('ClaimResponseDraftService — draft vs payer response (§5.6, WP-47/WP-68)', () => {
  function serviceWith(payerDecision: string) {
    const { ClaimResponseDraftService } = jest.requireActual<
      typeof import('./claim-response-draft.service')
    >('./claim-response-draft.service');

    const svc = new ClaimResponseDraftService({ enabled: true } as never);
    jest.spyOn(svc, 'build').mockResolvedValue({
      draft: true,
      serviceOrderId: 'order-1',
      authorizationRequestId: 'auth-1',
      reviewStatus: 'Pending',
      payerDecision,
      claimResponse: { resourceType: 'ClaimResponse' },
      validation: { valid: true },
    } as never);
    return svc;
  }

  it('404s while the payer has not answered', async () => {
    await expect(
      serviceWith('Pending').payerResponse('ten-1', 'order-1'),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('returns the decision once the payer has answered', async () => {
    const result = await serviceWith('PartiallyApproved').payerResponse(
      'ten-1',
      'order-1',
    );

    expect(result.draft).toBe(false);
    // Wire form per §5.6 — PARTIAL, not the stored PartiallyApproved.
    expect(result.outcome).toBe('PARTIAL');
  });

  it('still folds a pre-§3.5 stored value', async () => {
    const result = await serviceWith('Partial').payerResponse('ten-1', 'order-1');
    expect(result.outcome).toBe('PARTIAL');
  });
});
