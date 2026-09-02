import { readFileSync } from 'fs';
import { join } from 'path';
import { AgentMode, ParseStatus, ReconExceptionKind, ReconExceptionStatus, SubmissionStatus } from '../enums';
import { buildAgentInput, parseAgentOutput } from './recon-agent-payload';
import type { ReconExceptionEntity, RemittanceEntity } from '../entities/reconciliation.types';

const tenantId = '00000000-0000-4000-8000-000000000001';
const reconId = '33333333-3333-4333-8333-333333333333';

const remittance: RemittanceEntity = {
  id: '11111111-1111-4111-8111-111111111111',
  tenantId,
  claimSubmissionId: '22222222-2222-4222-8222-222222222222',
  paymentReference: 'BT-PAYLOAD',
  dateSettlement: new Date('2026-08-21'),
  xmlS3Key: 'era/BT-PAYLOAD.json',
  receivedAt: new Date(),
  parseStatus: ParseStatus.PARSED,
  parseError: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  lines: [],
};

const claimSubmission = {
  id: remittance.claimSubmissionId,
  tenantId,
  caseId: '44444444-4444-4444-8444-444444444444',
  claimId: 'CLM-PAYLOAD',
  payerId: 'INS026',
  submissionStatus: SubmissionStatus.ACKNOWLEDGED,
};

const caseRef = {
  id: claimSubmission.caseId,
  caseRef: claimSubmission.claimId,
  tenantId,
  payerId: 'INS026',
  paymentStatus: 'NOT_DUE' as never,
  status: 'PENDING',
  submissionStatus: SubmissionStatus.ACKNOWLEDGED,
  serviceLines: [],
};

describe('recon-agent-payload', () => {
  it('passes existingExceptions into agent input for WP-86 dedup', () => {
    const existing: ReconExceptionEntity[] = [
      {
        id: 'ex-stable-1',
        tenantId,
        reconciliationId: reconId,
        kind: ReconExceptionKind.MISSING_REMIT_LINE,
        activityId: 'A1',
        serviceLineId: null,
        remitLineId: null,
        status: ReconExceptionStatus.RESOLVED,
        resolutionKind: null,
        resolutionNotes: null,
        resolvedById: null,
        resolvedAt: new Date(),
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];

    const input = buildAgentInput({
      mode: AgentMode.SHADOW,
      materialityToleranceAed: 0,
      claimSubmission,
      caseRef,
      remittance,
      existingExceptions: existing,
    });

    expect(input.existingExceptions).toHaveLength(1);
    expect(input.existingExceptions![0].status).toBe(ReconExceptionStatus.RESOLVED);
  });

  it('reuses stable exception ids and skips duplicate agent findings', () => {
    const existing: ReconExceptionEntity[] = [
      {
        id: 'ex-stable-1',
        tenantId,
        reconciliationId: reconId,
        kind: ReconExceptionKind.EXTRA_REMIT_LINE,
        activityId: 'EXTRA-1',
        serviceLineId: null,
        remitLineId: null,
        status: ReconExceptionStatus.OPEN,
        resolutionKind: null,
        resolutionNotes: null,
        resolvedById: null,
        resolvedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];

    const first = parseAgentOutput({
      tenantId,
      agentOutput: {
        agentKey: 'reconciliation',
        decision: 'INVESTIGATE',
        recommendedAction: 'Investigate',
        explanation: 'extra line',
        confidence: 0.72,
        citedRuleIds: [],
        rollup: {
          billedAed: 100,
          paidAed: 0,
          varianceAed: 100,
          status: 'UNMATCHED',
          investigationStatus: 'OPEN',
        },
        lines: [],
        exceptions: [
          { kind: ReconExceptionKind.EXTRA_REMIT_LINE, activityId: 'EXTRA-1', status: 'OPEN' },
        ],
        actions: { shouldPost: false, varianceCase: null, denialHandoff: null },
      },
      remittance,
      claimSubmission,
      caseRef,
      reconciliation: {
        id: reconId,
        tenantId,
        caseId: caseRef.id,
        claimId: claimSubmission.claimId,
        payerId: 'INS026',
        billedAed: 100,
        paidAed: 0,
        varianceAed: 100,
        status: 'UNMATCHED' as never,
        investigationStatus: 'OPEN' as never,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      existingExceptions: existing,
    });

    expect(first.exceptions).toHaveLength(1);
    expect(first.exceptions[0].id).toBe('ex-stable-1');

    const second = parseAgentOutput({
      tenantId,
      agentOutput: {
        agentKey: 'reconciliation',
        decision: 'INVESTIGATE',
        recommendedAction: 'Investigate',
        explanation: 'extra line again',
        confidence: 0.72,
        citedRuleIds: [],
        rollup: {
          billedAed: 100,
          paidAed: 0,
          varianceAed: 100,
          status: 'UNMATCHED',
          investigationStatus: 'OPEN',
        },
        lines: [],
        exceptions: [
          { kind: ReconExceptionKind.EXTRA_REMIT_LINE, activityId: 'EXTRA-1', status: 'OPEN' },
        ],
        actions: { shouldPost: false, varianceCase: null, denialHandoff: null },
      },
      remittance,
      claimSubmission,
      caseRef,
      reconciliation: {
        id: reconId,
        tenantId,
        caseId: caseRef.id,
        claimId: claimSubmission.claimId,
        payerId: 'INS026',
        billedAed: 100,
        paidAed: 0,
        varianceAed: 100,
        status: 'UNMATCHED' as never,
        investigationStatus: 'OPEN' as never,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      existingExceptions: first.exceptions,
    });

    expect(second.exceptions).toHaveLength(1);
    expect(second.exceptions[0].id).toBe('ex-stable-1');
  });

  it('loadWorklistContext includes agentDecision for post-reload hydration', () => {
    const repoSrc = readFileSync(
      join(__dirname, '..', 'reconciliation.repository.ts'),
      'utf8',
    );
    expect(repoSrc).toMatch(/loadWorklistContext[\s\S]*?agentDecision:\s*true/);
  });
});
