import { BadRequestException, NotFoundException } from '@nestjs/common';
import { QueryStatus } from '@prisma/client';
import { CaseWorkflowStep, LEGAL_NOTE_KIND } from '../clinical-documentation/consultation-note.constants';
import { ConsultationNoteStatus } from '../ambient-listening/ambient-listening.enums';
import { DocumentationQueryBlockerService } from '../clinical-documentation/services/documentation-query-blocker.service';
import {
  RcmPipelineHandoffStatus,
  WP31_AUDIT_ACTION,
  WP31_DOMAIN_EVENT,
  wp31IdempotencyKey,
} from './rcm-pipeline.constants';
import { RcmPipelineHandoffService } from './rcm-pipeline-handoff.service';
import { RcmPipelineDispatchService } from './services/rcm-pipeline-dispatch.service';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CASE_ID = '11111111-1111-4111-8111-111111111111';
const NOTE_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const VISIT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const ENCOUNTER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ACTOR_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const CONTENT_HASH = Buffer.from('cafebabe', 'hex');

describe('RcmPipelineHandoffService (WP-31)', () => {
  const blocker = new DocumentationQueryBlockerService();
  let dispatch: { dispatch: jest.Mock };
  let prisma: {
    consultationNote: { findFirst: jest.Mock };
    case: { findFirst: jest.Mock; update: jest.Mock };
    rcmPipelineHandoff: {
      findFirst: jest.Mock;
      create: jest.Mock;
      update: jest.Mock;
    };
    auditEvent: { findFirst: jest.Mock; create: jest.Mock };
    visit: { findFirst: jest.Mock };
    $transaction: jest.Mock;
  };
  let service: RcmPipelineHandoffService;
  let note: Record<string, unknown>;
  let caseRow: Record<string, unknown>;
  let handoffRows: Record<string, unknown>[];
  let auditRows: unknown[];

  const seedHandoff = (status = RcmPipelineHandoffStatus.PENDING) => {
    handoffRows.push({
      id: 'handoff-1',
      tenantId: TENANT_A,
      caseId: CASE_ID,
      consultationNoteId: NOTE_ID,
      idempotencyKey: wp31IdempotencyKey(TENANT_A, CASE_ID),
      status,
      eventId: '00000000-0000-4000-8000-000000000099',
      attempts: 0,
      executionArn: null,
      dispatchedAt: null,
      lastError: null,
    });
  };

  beforeEach(() => {
    handoffRows = [];
    auditRows = [];
    seedHandoff();
    note = {
      id: NOTE_ID,
      tenantId: TENANT_A,
      visitId: VISIT_ID,
      encounterId: ENCOUNTER_ID,
      noteKind: LEGAL_NOTE_KIND,
      status: ConsultationNoteStatus.SIGNED,
      signedAt: new Date('2026-09-02T10:00:00.000Z'),
      contentHash: CONTENT_HASH,
      caseId: CASE_ID,
      deletedAt: null,
    };
    caseRow = {
      id: CASE_ID,
      tenantId: TENANT_A,
      consultationNoteId: NOTE_ID,
      workflowStep: CaseWorkflowStep.READY_FOR_ELIGIBILITY,
      eligibilityReference: '',
      documentationQueries: [],
      visit: { eligibilityReference: '90909090-9090-4909-8909-909090909090' },
      deletedAt: null,
    };

    dispatch = {
      dispatch: jest.fn().mockResolvedValue({
        accepted: true,
        stub: false,
        detailType: WP31_DOMAIN_EVENT,
      }),
    };

    prisma = {
      consultationNote: {
        findFirst: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
          if (where.id === NOTE_ID && where.tenantId === TENANT_A) return { ...note };
          return null;
        }),
      },
      case: {
        findFirst: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
          if (where.id === CASE_ID && where.tenantId === TENANT_A) return { ...caseRow };
          return null;
        }),
        update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          Object.assign(caseRow, data);
          return caseRow;
        }),
      },
      rcmPipelineHandoff: {
        findFirst: jest.fn(async ({ where }: { where: Record<string, unknown> }) => {
          if (where.idempotencyKey) {
            return handoffRows.find((row) => row.idempotencyKey === where.idempotencyKey) ?? null;
          }
          if (where.tenantId && where.caseId) {
            return (
              handoffRows.find(
                (row) => row.tenantId === where.tenantId && row.caseId === where.caseId,
              ) ?? null
            );
          }
          return (
            handoffRows.find((row) =>
              Object.entries(where).every(([key, value]) => row[key] === value),
            ) ?? null
          );
        }),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          const row = {
            id: `handoff-${handoffRows.length + 1}`,
            attempts: 0,
            executionArn: null,
            dispatchedAt: null,
            lastError: null,
            ...data,
          };
          handoffRows.push(row);
          return row;
        }),
        update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
          const row = handoffRows.find((item) => item.id === where.id);
          if (!row) throw new Error('missing handoff');
          Object.assign(row, data);
          return row;
        }),
      },
      auditEvent: {
        findFirst: jest.fn(async () => null),
        create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
          auditRows.push(data);
          return data;
        }),
      },
      visit: {
        findFirst: jest.fn(async () => ({
          id: VISIT_ID,
          tenantId: TENANT_A,
          eligibilityReference: '90909090-9090-4909-8909-909090909090',
          deletedAt: null,
        })),
      },
      $transaction: jest.fn(async (fn: (tx: typeof prisma) => Promise<unknown>) => fn(prisma)),
    };

    service = new RcmPipelineHandoffService(
      prisma as never,
      blocker,
      dispatch as unknown as RcmPipelineDispatchService,
    );
  });

  const baseInput = () => ({
    tenantId: TENANT_A,
    caseId: CASE_ID,
    consultationNoteId: NOTE_ID,
    actorId: ACTOR_ID,
  });

  it('dispatches post-commit for SIGNED legal CONSULTATION with linked Case', async () => {
    const result = await service.dispatchAfterSign(baseInput());
    expect(result.status).toBe(RcmPipelineHandoffStatus.DISPATCHED);
    expect(result.created).toBe(false);
    expect(dispatch.dispatch).toHaveBeenCalledTimes(1);
  });

  it('requires durable handoff row created during signing transaction', async () => {
    handoffRows = [];
    await expect(service.dispatchAfterSign(baseInput())).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects draft note', async () => {
    note.status = ConsultationNoteStatus.DRAFT;
    note.signedAt = null;
    note.contentHash = null;
    await expect(service.attemptHandoff(baseInput())).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects SOAP note', async () => {
    note.noteKind = 'SOAP';
    await expect(service.attemptHandoff(baseInput())).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects missing Case', async () => {
    prisma.case.findFirst.mockResolvedValueOnce(null);
    await expect(service.attemptHandoff(baseInput())).rejects.toBeInstanceOf(NotFoundException);
  });

  it('rejects Case/note mismatch', async () => {
    caseRow.consultationNoteId = '00000000-0000-4000-8000-000000000099';
    await expect(service.attemptHandoff(baseInput())).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects wrong workflowStep', async () => {
    caseRow.workflowStep = 'ELIGIBILITY';
    await expect(service.attemptHandoff(baseInput())).rejects.toBeInstanceOf(BadRequestException);
  });

  it('enforces tenant isolation', async () => {
    await expect(
      service.attemptHandoff({ ...baseInput(), tenantId: TENANT_B }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('retry is idempotent and does not republish after DISPATCHED', async () => {
    handoffRows[0]!.status = RcmPipelineHandoffStatus.DISPATCHED;
    const first = await service.dispatchAfterSign(baseInput());
    const second = await service.dispatchAfterSign(baseInput());
    expect(handoffRows).toHaveLength(1);
    expect(second.id).toBe(first.id);
    expect(dispatch.dispatch).not.toHaveBeenCalled();
  });

  it('already DISPATCHED retry causes no second EventBridge publish', async () => {
    handoffRows[0]!.status = RcmPipelineHandoffStatus.DISPATCHED;
    await service.retryHandoff({
      tenantId: TENANT_A,
      caseId: CASE_ID,
      actorId: ACTOR_ID,
    });
    expect(dispatch.dispatch).not.toHaveBeenCalled();
  });

  it('dispatches exactly one EventBridge event', async () => {
    await service.attemptHandoff(baseInput());
    expect(dispatch.dispatch).toHaveBeenCalledTimes(1);
    const call = dispatch.dispatch.mock.calls[0]![0];
    expect(call.payload.caseId).toBe(CASE_ID);
    expect(call.payload.consultationNoteId).toBe(NOTE_ID);
    expect(call.payload.visitId).toBe(VISIT_ID);
    expect(call.payload.encounterId).toBe(ENCOUNTER_ID);
  });

  it('event payload contains no clinical narrative', async () => {
    await service.attemptHandoff(baseInput());
    const serialized = JSON.stringify(dispatch.dispatch.mock.calls[0]![0]);
    expect(serialized).not.toMatch(/narrative|transcript|emirates/i);
    expect(serialized).not.toContain('CHIEF_COMPLAINT');
  });

  it('AWS failure does not mutate signed note', async () => {
    const before = { ...note };
    dispatch.dispatch.mockResolvedValueOnce({
      accepted: false,
      stub: true,
      detailType: WP31_DOMAIN_EVENT,
    });
    await service.attemptHandoff(baseInput());
    expect(note).toEqual(before);
  });

  it('AWS failure does not create duplicate Case', async () => {
    dispatch.dispatch.mockResolvedValueOnce({
      accepted: false,
      stub: true,
      detailType: WP31_DOMAIN_EVENT,
    });
    await service.attemptHandoff(baseInput());
    expect(prisma.case.update).not.toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ id: expect.anything() }) }),
    );
    expect(handoffRows).toHaveLength(1);
  });

  it('failed dispatch remains retryable', async () => {
    dispatch.dispatch.mockResolvedValueOnce({
      accepted: false,
      stub: true,
      detailType: WP31_DOMAIN_EVENT,
    });
    const failed = await service.attemptHandoff(baseInput());
    expect(failed.status).toBe(RcmPipelineHandoffStatus.DISPATCH_FAILED);
    dispatch.dispatch.mockResolvedValueOnce({
      accepted: true,
      stub: false,
      detailType: WP31_DOMAIN_EVENT,
    });
    handoffRows[0]!.status = RcmPipelineHandoffStatus.DISPATCH_FAILED;
    const retried = await service.retryHandoff({
      tenantId: TENANT_A,
      caseId: CASE_ID,
      actorId: ACTOR_ID,
    });
    expect(retried.status).toBe(RcmPipelineHandoffStatus.DISPATCHED);
    expect(dispatch.dispatch).toHaveBeenCalledTimes(2);
  });

  it('successful retry does not create second workflow row', async () => {
    const first = await service.attemptHandoff(baseInput());
    const second = await service.retryHandoff({
      tenantId: TENANT_A,
      caseId: CASE_ID,
      actorId: ACTOR_ID,
    });
    expect(second.id).toBe(first.id);
    expect(handoffRows).toHaveLength(1);
  });

  it('blocks OPEN documentation query', async () => {
    caseRow.documentationQueries = [
      { id: 'q1', reason: 'MissingMDM', status: QueryStatus.Open },
    ];
    const result = await service.attemptHandoff(baseInput());
    expect(result.status).toBe(RcmPipelineHandoffStatus.BLOCKED_DOCUMENTATION);
    expect(dispatch.dispatch).not.toHaveBeenCalled();
  });

  it('blocks ANSWERED documentation query', async () => {
    caseRow.documentationQueries = [
      { id: 'q2', reason: 'Other', status: QueryStatus.Answered },
    ];
    const result = await service.attemptHandoff(baseInput());
    expect(result.status).toBe(RcmPipelineHandoffStatus.BLOCKED_DOCUMENTATION);
    expect(dispatch.dispatch).not.toHaveBeenCalled();
  });

  it('allows CLOSED documentation query', async () => {
    caseRow.documentationQueries = [
      { id: 'q3', reason: 'Other', status: QueryStatus.Closed },
    ];
    const result = await service.attemptHandoff(baseInput());
    expect(result.status).toBe(RcmPipelineHandoffStatus.DISPATCHED);
  });

  it('does not call Eligibility service directly', () => {
    const source = require('fs').readFileSync(
      require('path').join(__dirname, 'rcm-pipeline-handoff.service.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/EligibilityService|eligibility\.service|runEligibility/i);
    expect(source).not.toMatch(/eligibilityCheck\.create/i);
  });

  it('writes audit events for dispatch lifecycle', async () => {
    dispatch.dispatch.mockResolvedValueOnce({
      accepted: false,
      stub: true,
      detailType: WP31_DOMAIN_EVENT,
    });
    await service.dispatchAfterSign(baseInput());
    const actions = auditRows.map((row) => (row as { action: string }).action);
    expect(actions).toContain(WP31_AUDIT_ACTION.DISPATCH_FAILED);
  });

  it('preserves signed contentHash reference in dispatch payload only', async () => {
    await service.attemptHandoff(baseInput());
    const payload = dispatch.dispatch.mock.calls[0]![0].payload;
    expect(payload.contentHashHex).toBe(CONTENT_HASH.toString('hex'));
    expect(JSON.stringify(payload)).not.toContain('bodyEnc');
  });

  it('syncs visit eligibilityReference onto Case when missing', async () => {
    await service.attemptHandoff(baseInput());
    expect(prisma.case.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: CASE_ID },
        data: expect.objectContaining({
          eligibilityReference: '90909090-9090-4909-8909-909090909090',
        }),
      }),
    );
  });

  it('does not reference StepFunctions StartExecution in handoff service', () => {
    const source = require('fs').readFileSync(
      require('path').join(__dirname, 'rcm-pipeline-handoff.service.ts'),
      'utf8',
    );
    expect(source).not.toMatch(/StartExecution|startClaimLifecycle/i);
  });
});
