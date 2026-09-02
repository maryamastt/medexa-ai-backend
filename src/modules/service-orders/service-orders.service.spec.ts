import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { LEGAL_NOTE_KIND } from '../clinical-documentation/consultation-note.constants';
import {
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

describe('TimeBasedUnitsService (WP-172)', () => {
  const service = new TimeBasedUnitsService();

  it('rejects endedAt before startedAt for pre-persistence validation', () => {
    expect(() =>
      service.assertValidSpan(
        new Date('2026-01-01T10:05:00.000Z'),
        new Date('2026-01-01T10:00:00.000Z'),
      ),
    ).toThrow(BadRequestException);
  });

  it('returns units null below minimum threshold', () => {
    const result = service.calculateUnits(true, 12, {
      timeMinimumMinutes: 13,
      timeUnitMinutes: 15,
    });
    expect(result.units).toBeNull();
    expect(result.belowMinimumBillable).toBe(true);
  });

  it('never uses 0 to represent below-minimum duration', () => {
    const result = service.calculateUnits(true, 5, {
      timeMinimumMinutes: 13,
      timeUnitMinutes: 15,
    });
    expect(result.units).not.toBe(0);
    expect(result.units).toBeNull();
  });

  it('calculates billable units for time-based services', () => {
    const result = service.calculateUnits(true, 30, {
      timeMinimumMinutes: 13,
      timeUnitMinutes: 15,
    });
    expect(result.units).toBe(2);
  });

  it('assigns one unit for non-time-based services', () => {
    const result = service.calculateUnits(false, null, {
      timeMinimumMinutes: null,
      timeUnitMinutes: null,
    });
    expect(result.units).toBe(1);
  });
});

describe('ServiceOrdersService (WP-172)', () => {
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

  it('creates service order attached to tenant/note/encounter/visit', async () => {
    const created = await service.createForNote(TENANT_A, NOTE_ID, actor, { code: '97110' });
    expect(created.noteId).toBe(NOTE_ID);
    expect(created.encounterId).toBe(ENCOUNTER_ID);
    expect(created.visitId).toBe(VISIT_ID);
    expect(created.tenantId).toBe(TENANT_A);
    expect(created.orderedById).toBe(CLINICIAN_ID);
    expect(created.isTimeBased).toBe(true);
    expect(created.startedAt).toBeNull();
    expect(created.units).toBeNull();
  });

  it('rejects invalid consultation note', async () => {
    await expect(
      service.createForNote(TENANT_A, '99999999-9999-4999-8999-999999999999', actor, { code: '97110' }),
    ).rejects.toThrow();
  });

  it('rejects cross-tenant access', async () => {
    await service.createForNote(TENANT_A, NOTE_ID, actor, { code: '97110' });
    await expect(service.getOrder(TENANT_B, ORDER_ID)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.startOrder(TENANT_B, ORDER_ID, actor)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('rejects invalid or inactive CPT', async () => {
    await expect(service.createForNote(TENANT_A, NOTE_ID, actor, { code: 'BADCODE' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
    store.cptActive['99213'] = false;
    await expect(service.createForNote(TENANT_A, NOTE_ID, actor, { code: '99213' })).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('recognizes time-based CPT metadata', async () => {
    const created = await service.createForNote(TENANT_A, NOTE_ID, actor, { code: '97140' });
    expect(created.isTimeBased).toBe(true);
    expect(created.timeMinimumMinutes).toBe(13);
    expect(created.timeUnitMinutes).toBe(15);
  });

  function allowPerformance() {
    store.orders[0].authRequirement = ServiceOrderAuthRequirement.NotRequired;
    store.orders[0].releaseState = ServiceOrderReleaseState.Released;
  }

  it('handles non-time-based CPT without fabricated timing', async () => {
    const created = await service.createForNote(TENANT_A, NOTE_ID, actor, { code: '99213' });
    expect(created.isTimeBased).toBe(false);
    allowPerformance();
    const completed = await service.completeOrder(TENANT_A, created.id, actor, {});
    expect(completed.measuredMinutes).toBeNull();
    expect(completed.units).toBe(1);
    expect(completed.performedAt).not.toBeNull();
  });

  it('records start timestamp and rejects duplicate start', async () => {
    await service.createForNote(TENANT_A, NOTE_ID, actor, { code: '97110' });
    allowPerformance();
    const started = await service.startOrder(TENANT_A, ORDER_ID, actor);
    expect(started.startedAt).not.toBeNull();
    await expect(service.startOrder(TENANT_A, ORDER_ID, actor)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('requires startedAt before completing time-based service', async () => {
    await service.createForNote(TENANT_A, NOTE_ID, actor, { code: '97110' });
    allowPerformance();
    await expect(service.completeOrder(TENANT_A, ORDER_ID, actor, {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('calculates measuredMinutes and units on completion', async () => {
    await service.createForNote(TENANT_A, NOTE_ID, actor, { code: '97110' });
    allowPerformance();
    store.orders[0].startedAt = new Date('2026-01-01T10:00:00.000Z');
    const completed = await service.completeOrder(TENANT_A, ORDER_ID, actor, {
      endedAt: '2026-01-01T10:30:00.000Z',
    });
    expect(completed.measuredMinutes).toBe(30);
    expect(completed.units).toBe(2);
    expect(completed.performedAt).toBe('2026-01-01T10:30:00.000Z');
  });

  it('sets units null when below minimum billable duration', async () => {
    await service.createForNote(TENANT_A, NOTE_ID, actor, { code: '97110' });
    allowPerformance();
    store.orders[0].startedAt = new Date('2026-01-01T10:00:00.000Z');
    const completed = await service.completeOrder(TENANT_A, ORDER_ID, actor, {
      endedAt: '2026-01-01T10:10:00.000Z',
    });
    expect(completed.measuredMinutes).toBe(10);
    expect(completed.units).toBeNull();
    expect(completed.belowMinimumBillable).toBe(true);
    expect(completed.units).not.toBe(0);
  });

  it('prevents silent re-completion of completed service', async () => {
    await service.createForNote(TENANT_A, NOTE_ID, actor, { code: '99213' });
    allowPerformance();
    await service.completeOrder(TENANT_A, ORDER_ID, actor, {});
    await expect(service.completeOrder(TENANT_A, ORDER_ID, actor, {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('does not sign consultation note or create case', async () => {
    await service.createForNote(TENANT_A, NOTE_ID, actor, { code: '99213' });
    expect(store.note.status).toBe('DRAFT');
    expect(store.note.signedAt).toBeNull();
    expect(store.caseCount).toBe(0);
  });

  it('does not set patient notification fields', async () => {
    await service.createForNote(TENANT_A, NOTE_ID, actor, { code: '99213' });
    allowPerformance();
    await service.completeOrder(TENANT_A, ORDER_ID, actor, {});
    const detail = await service.getOrder(TENANT_A, ORDER_ID);
    expect(detail.patientNotifiedAt).toBeNull();
    expect(detail.patientDecision).toBeNull();
  });

  it('reuses pending duplicate order for same note and CPT', async () => {
    const first = await service.createForNote(TENANT_A, NOTE_ID, actor, { code: '97110' });
    const second = await service.createForNote(TENANT_A, NOTE_ID, actor, { code: '97110' });
    expect(second.id).toBe(first.id);
    expect(store.orders).toHaveLength(1);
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
  const cptActive: Record<string, boolean> = {
    '97110': true,
    '97140': true,
    '99213': true,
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
    '97140': {
      code: '97140',
      description: 'Manual therapy',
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
  let caseCount = 0;

  const prisma = {
    consultationNote: {
      findFirst: jest.fn(async ({ where }: { where: { id?: string } }) =>
        where.id === NOTE_ID ? { ...note } : null,
      ),
    },
    dictCpt: {
      findUnique: jest.fn(async ({ where }: { where: { code: string } }) => {
        const row = cpts[where.code];
        if (!row) return null;
        return { ...row, active: cptActive[where.code] ?? row.active };
      }),
    },
    authorizationRequest: {
      findFirst: jest.fn(async () => null),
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
    cptActive,
    get caseCount() {
      return caseCount;
    },
  };
}
