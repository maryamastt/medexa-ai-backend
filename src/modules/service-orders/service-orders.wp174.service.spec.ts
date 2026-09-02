import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { LEGAL_NOTE_KIND } from '../clinical-documentation/consultation-note.constants';
import { PayerDecision } from '../preauth/constants/preauth-enums';
import {
  PatientDecision,
  ServiceOrderAuthRequirement,
  ServiceOrderReleaseState,
} from './service-orders.constants';
import { ServiceOrdersService } from './service-orders.service';
import { TimeBasedCptService } from './services/time-based-cpt.service';
import { TimeBasedUnitsService } from './services/time-based-units.service';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const NOTE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ENCOUNTER_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const VISIT_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const CLINICIAN_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const ORDER_ID = '11111111-1111-4111-8111-111111111111';

describe('ServiceOrdersService (WP-174)', () => {
  const actor = {
    id: CLINICIAN_ID,
    email: 'clinician@test.local',
    firstName: 'Clin',
    lastName: 'Ician',
    tenant: { id: TENANT_A, name: 'Tenant A', slug: 'tenant-a' },
    role: { name: 'CLINICIAN' },
    permissions: ['*'],
  };

  let store: ReturnType<typeof createStore>;
  let service: ServiceOrdersService;

  beforeEach(() => {
    store = createStore();
    service = new ServiceOrdersService(
      store.prisma as never,
      new TimeBasedCptService(),
      new TimeBasedUnitsService(),
    );
  });

  function approvedRequiredOrder() {
    store.orders[0] = {
      ...store.orders[0],
      authRequirement: ServiceOrderAuthRequirement.Required,
      authorizationNumber: 'AUTH-123',
      releaseState: ServiceOrderReleaseState.Released,
    };
    store.authByOrder[ORDER_ID] = { payerDecision: PayerDecision.APPROVED };
  }

  it('records patientNotifiedAt using backend-controlled timestamp', async () => {
    await service.createForNote(TENANT_A, NOTE_ID, actor, { code: '99213' });
    approvedRequiredOrder();
    const before = Date.now();
    const result = await service.recordPatientNotification(TENANT_A, ORDER_ID, actor, {
      decision: PatientDecision.ProceedSelfPay,
    });
    const after = Date.now();
    expect(result.patientNotifiedAt).not.toBeNull();
    const notifiedMs = new Date(result.patientNotifiedAt!).getTime();
    expect(notifiedMs).toBeGreaterThanOrEqual(before);
    expect(notifiedMs).toBeLessThanOrEqual(after);
  });

  it('records ProceedSelfPay, Decline, and Deferred decisions', async () => {
    await service.createForNote(TENANT_A, NOTE_ID, actor, { code: '99213' });
    approvedRequiredOrder();
    const proceed = await service.recordPatientNotification(TENANT_A, ORDER_ID, actor, {
      decision: PatientDecision.ProceedSelfPay,
    });
    expect(proceed.patientDecision).toBe(PatientDecision.ProceedSelfPay);
    expect(proceed.releaseState).toBe(ServiceOrderReleaseState.Released);

    store.orders[0].patientNotifiedAt = null;
    store.orders[0].patientDecision = null;
    const decline = await service.recordPatientNotification(TENANT_A, ORDER_ID, actor, {
      decision: PatientDecision.Decline,
    });
    expect(decline.patientDecision).toBe(PatientDecision.Decline);
    expect(decline.releaseState).toBe(ServiceOrderReleaseState.Blocked);

    store.orders[0].patientNotifiedAt = null;
    store.orders[0].patientDecision = null;
    const deferred = await service.recordPatientNotification(TENANT_A, ORDER_ID, actor, {
      decision: PatientDecision.Deferred,
    });
    expect(deferred.patientDecision).toBe(PatientDecision.Deferred);
    expect(deferred.releaseState).toBe(ServiceOrderReleaseState.Blocked);
  });

  it('rejects invalid decision values', async () => {
    await service.createForNote(TENANT_A, NOTE_ID, actor, { code: '99213' });
    approvedRequiredOrder();
    await expect(
      service.recordPatientNotification(TENANT_A, ORDER_ID, actor, {
        decision: 'Invalid' as never,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects cross-tenant notification', async () => {
    await service.createForNote(TENANT_A, NOTE_ID, actor, { code: '99213' });
    approvedRequiredOrder();
    await expect(
      service.recordPatientNotification(TENANT_B, ORDER_ID, actor, {
        decision: PatientDecision.ProceedSelfPay,
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('blocks start before required notification even when releaseState is Released', async () => {
    await service.createForNote(TENANT_A, NOTE_ID, actor, { code: '97110' });
    approvedRequiredOrder();
    await expect(service.startOrder(TENANT_A, ORDER_ID, actor)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('allows start only after valid ProceedSelfPay notification', async () => {
    await service.createForNote(TENANT_A, NOTE_ID, actor, { code: '97110' });
    approvedRequiredOrder();
    await service.recordPatientNotification(TENANT_A, ORDER_ID, actor, {
      decision: PatientDecision.ProceedSelfPay,
    });
    const started = await service.startOrder(TENANT_A, ORDER_ID, actor);
    expect(started.startedAt).not.toBeNull();
  });

  it('keeps start blocked after Decline', async () => {
    await service.createForNote(TENANT_A, NOTE_ID, actor, { code: '97110' });
    approvedRequiredOrder();
    await service.recordPatientNotification(TENANT_A, ORDER_ID, actor, {
      decision: PatientDecision.Decline,
    });
    await expect(service.startOrder(TENANT_A, ORDER_ID, actor)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('is idempotent for repeated identical notification requests', async () => {
    await service.createForNote(TENANT_A, NOTE_ID, actor, { code: '99213' });
    approvedRequiredOrder();
    const first = await service.recordPatientNotification(TENANT_A, ORDER_ID, actor, {
      decision: PatientDecision.ProceedSelfPay,
    });
    const second = await service.recordPatientNotification(TENANT_A, ORDER_ID, actor, {
      decision: PatientDecision.ProceedSelfPay,
    });
    expect(second.patientNotifiedAt).toBe(first.patientNotifiedAt);
    expect(second.patientDecision).toBe(first.patientDecision);
  });

  it('rejects conflicting decision overwrite', async () => {
    await service.createForNote(TENANT_A, NOTE_ID, actor, { code: '99213' });
    approvedRequiredOrder();
    await service.recordPatientNotification(TENANT_A, ORDER_ID, actor, {
      decision: PatientDecision.ProceedSelfPay,
    });
    await expect(
      service.recordPatientNotification(TENANT_A, ORDER_ID, actor, {
        decision: PatientDecision.Decline,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('does not sign consultation note or create case', async () => {
    await service.createForNote(TENANT_A, NOTE_ID, actor, { code: '99213' });
    approvedRequiredOrder();
    await service.recordPatientNotification(TENANT_A, ORDER_ID, actor, {
      decision: PatientDecision.ProceedSelfPay,
    });
    expect(store.note.status).toBe('DRAFT');
    expect(store.note.signedAt).toBeNull();
    expect(store.caseCount).toBe(0);
  });

  it('preserves WP-172 measured-time completion after notification release', async () => {
    await service.createForNote(TENANT_A, NOTE_ID, actor, { code: '97110' });
    approvedRequiredOrder();
    await service.recordPatientNotification(TENANT_A, ORDER_ID, actor, {
      decision: PatientDecision.ProceedSelfPay,
    });
    store.orders[0].startedAt = new Date('2026-01-01T10:00:00.000Z');
    const completed = await service.completeOrder(TENANT_A, ORDER_ID, actor, {
      endedAt: '2026-01-01T10:30:00.000Z',
    });
    expect(completed.measuredMinutes).toBe(30);
    expect(completed.units).toBe(2);
  });
});

function createStore() {
  const note = {
    id: NOTE_ID,
    tenantId: TENANT_A,
    visitId: VISIT_ID,
    encounterId: ENCOUNTER_ID,
    noteKind: LEGAL_NOTE_KIND,
    status: 'DRAFT',
    signedAt: null,
    caseId: null,
  };
  const cpts: Record<string, {
    code: string;
    description: string;
    active: boolean;
    isTimeBased: boolean;
    timeMinimumMinutes: number | null;
    timeUnitMinutes: number | null;
  }> = {
    '97110': {
      code: '97110',
      description: 'Therapeutic exercises',
      active: true,
      isTimeBased: true,
      timeMinimumMinutes: 13,
      timeUnitMinutes: 15,
    },
    '99213': {
      code: '99213',
      description: 'Office visit',
      active: true,
      isTimeBased: false,
      timeMinimumMinutes: null,
      timeUnitMinutes: null,
    },
  };
  const orders: Array<Record<string, unknown>> = [];
  const authByOrder: Record<string, { payerDecision: string }> = {};
  let caseCount = 0;

  const prisma = {
    consultationNote: {
      findFirst: jest.fn(async ({ where }: { where: { id?: string } }) =>
        where.id === NOTE_ID ? { ...note } : null,
      ),
    },
    dictCpt: {
      findUnique: jest.fn(async ({ where }: { where: { code: string } }) => cpts[where.code] ?? null),
    },
    authorizationRequest: {
      findFirst: jest.fn(async ({ where }: { where: { serviceOrderId?: string } }) => {
        if (!where.serviceOrderId) return null;
        return authByOrder[where.serviceOrderId] ?? null;
      }),
    },
    serviceOrder: {
      findFirst: jest.fn(async (args: { where: Record<string, unknown> }) => {
        const where = args.where;
        if (where.id) {
          const row = orders.find((item) => item.id === where.id);
          return row ? { ...row, cptCode: cpts[String(row.code)] } : null;
        }
        if (where.noteId && where.code) {
          const match = orders.find(
            (row) =>
              row.noteId === where.noteId
              && row.code === where.code
              && !row.startedAt
              && !row.performedAt,
          );
          return match ? { ...match, cptCode: cpts[String(match.code)] } : null;
        }
        return null;
      }),
      findMany: jest.fn(async () =>
        orders.map((row) => ({ ...row, cptCode: cpts[String(row.code)] })),
      ),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: ORDER_ID, ...data };
        orders.push(row);
        return { ...row, cptCode: cpts[String(data.code)] };
      }),
      update: jest.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const index = orders.findIndex((row) => row.id === where.id);
        orders[index] = { ...orders[index], ...data };
        const row = orders[index];
        if (row.startedAt && row.endedAt) {
          const started = new Date(String(row.startedAt));
          const ended = new Date(String(row.endedAt));
          row.measuredMinutes = Math.floor((ended.getTime() - started.getTime()) / 60_000);
        } else {
          row.measuredMinutes = null;
        }
        return { ...row, cptCode: cpts[String(row.code)] };
      }),
    },
    case: {
      create: jest.fn(async () => {
        caseCount += 1;
        return { id: 'case' };
      }),
    },
  };

  return {
    prisma,
    note,
    orders,
    authByOrder,
    get caseCount() {
      return caseCount;
    },
  };
}
