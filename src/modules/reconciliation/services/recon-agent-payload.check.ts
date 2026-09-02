/**
 * ponytail: self-check for buildAgentInput / parseAgentOutput vs docs shapes.
 * Run: npx ts-node --transpile-only src/modules/reconciliation/services/recon-agent-payload.check.ts
 */
import { AgentMode, SubmissionStatus } from '../enums';
import {
  buildAgentInput,
  eraMetaFromRemittance,
  parseAgentOutput,
} from './recon-agent-payload';
import type { RemittanceEntity } from '../entities/reconciliation.types';
import { ParseStatus } from '../enums';

function ok(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

const remittance: RemittanceEntity = {
  id: '11111111-1111-4111-8111-111111111111',
  tenantId: '00000000-0000-4000-8000-000000000001',
  claimSubmissionId: '22222222-2222-4222-8222-222222222222',
  paymentReference: 'BT-CHECK',
  dateSettlement: new Date('2026-08-21'),
  xmlS3Key: 'era/BT-CHECK.json',
  receivedAt: new Date(),
  parseStatus: ParseStatus.PARSED,
  parseError: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  lines: [
    {
      id: 'l1',
      tenantId: '00000000-0000-4000-8000-000000000001',
      remittanceId: '11111111-1111-4111-8111-111111111111',
      activityId: 'A1',
      code: '99213',
      netAed: 100,
      paymentAmountAed: 100,
      varianceAed: 0,
      denialCodeId: null,
      status: 'UNMATCHED' as never,
      quantity: 1,
      type: 'CPT',
      start: '2026-08-01',
      createdAt: new Date(),
    },
  ],
};

const meta = eraMetaFromRemittance(remittance, ['warn-1']);
ok(Boolean(meta.lines?.A1?.quantity === 1), 'eraMeta stores quantity');
ok(meta.parseErrors?.[0] === 'warn-1', 'eraMeta stores parseErrors');

const input = buildAgentInput({
  mode: AgentMode.SHADOW,
  materialityToleranceAed: 0,
  claimSubmission: {
    id: remittance.claimSubmissionId,
    tenantId: remittance.tenantId,
    caseId: '33333333-3333-4333-8333-333333333333',
    claimId: 'CLM-CHECK',
    payerId: 'INS026',
    submissionStatus: SubmissionStatus.ACKNOWLEDGED,
  },
  caseRef: {
    id: '33333333-3333-4333-8333-333333333333',
    caseRef: 'CLM-CHECK',
    tenantId: remittance.tenantId,
    payerId: 'INS026',
    paymentStatus: 'NOT_DUE' as never,
    status: 'PENDING',
    submissionStatus: SubmissionStatus.ACKNOWLEDGED,
    serviceLines: [
      {
        id: 's1',
        caseId: '33333333-3333-4333-8333-333333333333',
        activityId: 'A1',
        code: '99213',
        netAed: 100,
      },
    ],
  },
  remittance,
  eraMeta: meta,
});

ok(input.era.remittanceId === remittance.id, 'era.remittanceId');
ok(input.era.paymentReference === 'BT-CHECK', 'era.paymentReference');
ok(input.era.lines[0].quantity === 1, 'era.lines.quantity from meta');
ok(input.claim.submissionStatus === SubmissionStatus.ACKNOWLEDGED, 'claim ACK');
ok(Array.isArray(input.era.parseErrors), 'parseErrors array');

const fakeOutput = {
  agentKey: 'reconciliation' as const,
  decision: 'POST_PAYMENT',
  recommendedAction: 'Post payment',
  explanation: 'matched',
  confidence: 0.94,
  citedRuleIds: ['RECON-VR-79'],
  rollup: {
    billedAed: 100,
    paidAed: 100,
    varianceAed: 0,
    status: 'MATCHED',
    investigationStatus: 'NONE',
  },
  lines: [
    {
      activityId: 'A1',
      status: 'MATCHED',
      netAed: 100,
      paymentAmountAed: 100,
      varianceAed: 0,
      denialCodeId: null,
      serviceLineMatched: true,
    },
  ],
  exceptions: [],
  actions: { shouldPost: true, varianceCase: null, denialHandoff: null },
};

const parsed = parseAgentOutput({
  tenantId: remittance.tenantId,
  agentOutput: fakeOutput,
  remittance,
  claimSubmission: input.claim as never,
  caseRef: {
    id: input.claim.caseId,
    caseRef: input.claim.claimId,
    tenantId: remittance.tenantId,
    payerId: input.claim.payerId,
    paymentStatus: 'NOT_DUE' as never,
    status: 'PENDING',
    submissionStatus: SubmissionStatus.ACKNOWLEDGED,
    serviceLines: [
      {
        id: 's1',
        caseId: input.claim.caseId,
        activityId: 'A1',
        code: '99213',
        netAed: 100,
      },
    ],
  },
});

ok(parsed.reconciliation.decision === 'POST_PAYMENT', 'parse decision');
ok(parsed.reconciliation.billedAed === 100, 'parse rollup');
ok(parsed.lines[0].status === 'MATCHED', 'parse line status');

console.log('recon-agent-payload.check: ok');
