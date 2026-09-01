import { toAgentRecommendation } from './services/agent-recommendation.serializer';
import { formatExceptionForApi } from './services/exception-api.serializer';
import {
  InvestigationStatus,
  ReconExceptionKind,
  ReconExceptionResolutionKind,
  ReconExceptionStatus,
  ReconStatus,
} from './enums';
import { AgentMode } from '../../common/enums';

describe('Reconciliation API §5.8 wire contracts', () => {
  it('formats case reconciliation detail with snake_case investigation + agent_recommendation', () => {
    const agentRecommendation = toAgentRecommendation({
      decision: ReconStatus.MATCHED,
      confidence: 0.96,
      explanation: 'All lines matched.',
      recommendedAction: 'Post payment',
      citedRuleIds: ['RECON-VR-83'],
      mode: AgentMode.AUTONOMOUS,
    });

    const detail = {
      claim_id: '22222222-2222-4222-8222-222222222222',
      investigation_status: InvestigationStatus.RESOLVED,
      variance_case: null,
      agent_recommendation: agentRecommendation,
      exceptions: [],
    };

    expect(detail).toMatchObject({
      claim_id: expect.any(String),
      investigation_status: 'RESOLVED',
      agent_recommendation: {
        decision: 'RECONCILED',
        confidence: 96,
        mode: AgentMode.AUTONOMOUS,
        rulesApplied: [{ id: 'RECON-VR-83' }],
      },
    });
  });

  it('formats exception rows with mismatch_context and resolution_kind', () => {
    const row = formatExceptionForApi(
      {
        id: 'ex-1',
        tenantId: 't',
        reconciliationId: 'recon-1',
        kind: ReconExceptionKind.EXTRA_REMIT_LINE,
        activityId: 'ACT-9',
        serviceLineId: null,
        remitLineId: 'rl-1',
        status: ReconExceptionStatus.RESOLVED,
        resolutionKind: ReconExceptionResolutionKind.UNPAID_ACTIVITY,
        resolutionNotes: 'portal confirmed',
        resolvedById: 'user-1',
        resolvedAt: new Date('2026-01-01T00:00:00.000Z'),
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        updatedAt: new Date('2026-01-02T00:00:00.000Z'),
      },
      {
        caseRef: {
          id: 'case-1',
          caseRef: 'CLM-1',
          tenantId: 't',
          payerId: 'INS026',
          paymentStatus: 'NOT_DUE' as never,
          status: 'PENDING',
          submissionStatus: 'ACKNOWLEDGED' as never,
          serviceLines: [],
        },
        remitLines: [
          {
            id: 'rl-1',
            tenantId: 't',
            remittanceId: 'rem-1',
            activityId: 'ACT-9',
            code: '99213',
            netAed: 200,
            paymentAmountAed: 200,
            varianceAed: 0,
            status: ReconStatus.UNMATCHED,
            serviceLineId: null,
            createdAt: new Date(),
          },
        ],
      },
    );

    expect(row).toMatchObject({
      id: 'ex-1',
      kind: 'ExtraRemitLine',
      status: 'Resolved',
      resolution_kind: 'UnpaidActivity',
      resolution_notes: 'portal confirmed',
      mismatch_context: {
        activity_id: 'ACT-9',
        era_side: expect.objectContaining({ code: '99213', paid_aed: 200 }),
      },
    });
  });
});
