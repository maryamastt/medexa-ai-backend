import { EligibilityOutcome } from '@prisma/client';
import { EligibilityError } from '../eligibility.error';
import {
  EligibilityDownstreamHandoffService,
  type EligibilityDownstreamHandoffInput,
} from './eligibility-downstream-handoff.service';
import { toPrismaVisitEligibilityState } from './eligibility-outcome-sync';
import { assertCaseEligibilityVerified } from '../../claim-submission/services/assembly-gates';

const TENANT = '0ba0e864-a355-4ee1-8542-1c7f2f3ca492';
const VISIT = '11111111-1111-4111-8111-111111111111';
const CHECK = '22222222-2222-4222-8222-222222222222';
const CHECK_B = '33333333-3333-4333-8333-333333333333';
const PATIENT = '44444444-4444-4444-8444-444444444444';
const PAYER = '55555555-5555-4555-8555-555555555555';
const COVERAGE = '66666666-6666-4666-8666-666666666666';
const USER = '77777777-7777-4777-8777-777777777777';
const AUTH_OLD = '88888888-8888-4888-8888-888888888888';
const AUTH_MATCH = '99999999-9999-4999-8999-999999999999';

type Store = {
  visits: Map<string, Record<string, unknown>>;
  cases: Map<string, Record<string, unknown>>;
  orders: Map<string, Record<string, unknown>>;
  auths: Map<string, Record<string, unknown>>;
  createCounts: {
    visitUpdate: number;
    case: number;
    encounter: number;
    note: number;
    order: number;
    auth: number;
    dictCpt: number;
  };
  failVisitUpdate?: boolean;
};

function baseInput(
  overrides: Partial<EligibilityDownstreamHandoffInput> = {},
): EligibilityDownstreamHandoffInput {
  return {
    tenantId: TENANT,
    visitId: VISIT,
    eligibilityCheckId: CHECK,
    outcome: 'ELIGIBLE',
    department: 'Orthopaedics',
    authRequired: false,
    coverageId: COVERAGE,
    payerId: PAYER,
    patientId: PATIENT,
    facilityId: 'FAC-1',
    requestedCptCode: '99213',
    serviceDescription: 'Office visit',
    actorUserId: USER,
    ...overrides,
  };
}

function createMockPrisma(store: Store) {
  const applyVisitUpdate = (whereId: string, data: Record<string, unknown>) => {
    if (store.failVisitUpdate) {
      throw new Error('simulated prisma visit update failure');
    }
    store.createCounts.visitUpdate += 1;
    const row = store.visits.get(whereId)!;
    Object.assign(row, data);
    return row;
  };

  const tx = {
    visit: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        const row = store.visits.get(String(where.id));
        if (!row || row.tenantId !== where.tenantId) return null;
        return row;
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => applyVisitUpdate(where.id, data),
    },
    $queryRaw: async (
      strings: TemplateStringsArray,
      ...values: unknown[]
    ) => {
      void strings;
      const visitId = String(values[0]);
      const tenantId = String(values[1]);
      const row = store.visits.get(visitId);
      if (!row || row.tenantId !== tenantId) return [];
      return [
        {
          id: row.id,
          department: row.department,
          eligibility_reference: row.eligibilityReference ?? null,
        },
      ];
    },
    $executeRaw: async (
      strings: TemplateStringsArray,
      ...values: unknown[]
    ) => {
      // Tagged template from syncCanonicalVisit: state, checkId, visitId, tenantId
      void strings;
      const eligibilityState = String(values[0]);
      const eligibilityReference = String(values[1]);
      const visitId = String(values[2]);
      const tenantId = String(values[3]);
      const row = store.visits.get(visitId);
      if (!row || row.tenantId !== tenantId) return 0;
      applyVisitUpdate(visitId, { eligibilityState, eligibilityReference });
      return 1;
    },
  };

  const prisma = {
    $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx),
    case: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        for (const row of store.cases.values()) {
          if (
            row.tenantId === where.tenantId &&
            row.visitId === where.visitId &&
            row.eligibilityReference === where.eligibilityReference
          ) {
            return row;
          }
        }
        return null;
      },
      create: async () => {
        store.createCounts.case += 1;
        throw new Error('Case.create must not be called by Eligibility handoff');
      },
    },
    serviceOrder: {
      findMany: async ({
        where,
        orderBy,
      }: {
        where: Record<string, unknown>;
        orderBy?: { createdAt?: 'asc' | 'desc' };
      }) => {
        const rows = [...store.orders.values()].filter((row) => {
          if (row.tenantId !== where.tenantId || row.visitId !== where.visitId) {
            return false;
          }
          if (where.deletedAt === null && row.deletedAt != null) return false;
          const authFilter = where.authorizationRequest as
            | { isNot?: null }
            | undefined;
          if (authFilter?.isNot === null) {
            return row.authorizationRequest != null;
          }
          return true;
        });
        if (orderBy?.createdAt === 'asc') {
          rows.sort(
            (a, b) =>
              new Date(String(a.createdAt ?? 0)).getTime() -
              new Date(String(b.createdAt ?? 0)).getTime(),
          );
        }
        return rows;
      },
      findFirst: async () => null,
      create: async () => {
        store.createCounts.order += 1;
        throw new Error('ServiceOrder.create must not be called');
      },
    },
    authorizationRequest: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) =>
        store.auths.get(String(where.id)) ?? null,
      create: async () => {
        store.createCounts.auth += 1;
        throw new Error('AuthorizationRequest.create must not be called');
      },
    },
    encounter: {
      create: async () => {
        store.createCounts.encounter += 1;
        throw new Error('Encounter.create must not be called');
      },
    },
    consultationNote: {
      create: async () => {
        store.createCounts.note += 1;
        throw new Error('ConsultationNote.create must not be called');
      },
    },
    dictCpt: {
      upsert: async () => {
        store.createCounts.dictCpt += 1;
        throw new Error('DictCpt.upsert must not be called');
      },
    },
    visit: tx.visit,
  };

  return { prisma, tx };
}

function seedStore(department = 'Orthopaedics'): Store {
  return {
    visits: new Map([
      [
        VISIT,
        {
          id: VISIT,
          tenantId: TENANT,
          department,
          eligibilityState: EligibilityOutcome.Pending,
          eligibilityReference: null,
          checkedInById: USER,
          deletedAt: null,
        },
      ],
    ]),
    cases: new Map(),
    orders: new Map(),
    auths: new Map(),
    createCounts: {
      visitUpdate: 0,
      case: 0,
      encounter: 0,
      note: 0,
      order: 0,
      auth: 0,
      dictCpt: 0,
    },
  };
}

function assertNoSyntheticCreates(store: Store): void {
  expect(store.createCounts.case).toBe(0);
  expect(store.createCounts.encounter).toBe(0);
  expect(store.createCounts.note).toBe(0);
  expect(store.createCounts.order).toBe(0);
  expect(store.createCounts.auth).toBe(0);
  expect(store.createCounts.dictCpt).toBe(0);
}

describe('EligibilityDownstreamHandoffService (no synthetic clinical writes)', () => {
  const originalUrl = process.env.DATABASE_URL;

  beforeEach(() => {
    process.env.DATABASE_URL = 'postgresql://local/test';
  });

  afterAll(() => {
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
  });

  it('A. ELIGIBLE no-auth + no Case → CASE/DEFERRED, Visit synced, no Case created', async () => {
    const store = seedStore();
    const { prisma } = createMockPrisma(store);
    const service = new EligibilityDownstreamHandoffService(prisma as never);
    const result = await service.execute(baseInput({ authRequired: false }));
    expect(result).toMatchObject({
      route: 'CASE',
      status: 'DEFERRED',
      reason: 'MISSING_CASE',
    });
    expect(result.caseId).toBeUndefined();
    expect(store.visits.get(VISIT)?.eligibilityState).toBe(EligibilityOutcome.Eligible);
    expect(store.visits.get(VISIT)?.eligibilityReference).toBe(CHECK);
    assertNoSyntheticCreates(store);
  });

  it('B. ELIGIBLE no-auth + exact existing Case → CASE/READY', async () => {
    const store = seedStore();
    store.cases.set('case-1', {
      id: 'case-1',
      tenantId: TENANT,
      visitId: VISIT,
      eligibilityReference: CHECK,
      deletedAt: null,
    });
    const { prisma } = createMockPrisma(store);
    const service = new EligibilityDownstreamHandoffService(prisma as never);
    const result = await service.execute(baseInput({ authRequired: false }));
    expect(result).toMatchObject({
      route: 'CASE',
      status: 'READY',
      caseId: 'case-1',
      reused: true,
    });
    assertNoSyntheticCreates(store);
  });

  it('C. ELIGIBLE auth-required + missing ServiceOrder → PREAUTH/DEFERRED', async () => {
    const store = seedStore();
    const { prisma } = createMockPrisma(store);
    const service = new EligibilityDownstreamHandoffService(prisma as never);
    const result = await service.execute(baseInput({ authRequired: true }));
    expect(result).toMatchObject({
      route: 'PREAUTH',
      status: 'DEFERRED',
      reason: 'MISSING_SERVICE_ORDER',
    });
    expect(result.authorizationRequestId).toBeUndefined();
    expect(store.visits.get(VISIT)?.eligibilityReference).toBe(CHECK);
    assertNoSyntheticCreates(store);
  });

  it('D. ELIGIBLE auth-required + proven AuthorizationRequest → PREAUTH/READY', async () => {
    const store = seedStore();
    const auth = {
      id: AUTH_MATCH,
      tenantId: TENANT,
      deletedAt: null,
      topFactors: [
        {
          eligibilityCheckId: CHECK,
          department: 'Orthopaedics',
        },
      ],
    };
    store.auths.set(AUTH_MATCH, auth);
    store.orders.set('ord-1', {
      id: 'ord-1',
      tenantId: TENANT,
      visitId: VISIT,
      deletedAt: null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      authorizationRequest: auth,
    });
    const { prisma } = createMockPrisma(store);
    const service = new EligibilityDownstreamHandoffService(prisma as never);
    const result = await service.execute(baseInput({ authRequired: true }));
    expect(result).toMatchObject({
      route: 'PREAUTH',
      status: 'READY',
      authorizationRequestId: AUTH_MATCH,
      reused: true,
    });
    assertNoSyntheticCreates(store);
  });

  it('E/F/G. NOT_ELIGIBLE / AMBIGUOUS / PENDING block with Visit sync only', async () => {
    for (const [outcome, route, status, reason] of [
      ['NOT_ELIGIBLE', 'BLOCKED', 'BLOCKED', 'NOT_ELIGIBLE'],
      ['AMBIGUOUS', 'REVIEW', 'REVIEW', 'AMBIGUOUS'],
      ['PENDING', 'BLOCKED', 'BLOCKED', 'PENDING'],
    ] as const) {
      const store = seedStore();
      const { prisma } = createMockPrisma(store);
      const service = new EligibilityDownstreamHandoffService(prisma as never);
      const result = await service.execute(baseInput({ outcome }));
      expect(result.route).toBe(route);
      expect(result.status).toBe(status);
      expect(result.reason).toBe(reason);
      expect(result.caseId).toBeUndefined();
      expect(result.authorizationRequestId).toBeUndefined();
      expect(store.visits.get(VISIT)?.eligibilityReference).toBe(CHECK);
      assertNoSyntheticCreates(store);
    }
  });

  it('H. BYPASSED → Visit synced, CASE/DEFERRED, no fabricated clinical rows', async () => {
    const store = seedStore();
    const { prisma } = createMockPrisma(store);
    const service = new EligibilityDownstreamHandoffService(prisma as never);
    const result = await service.execute(
      baseInput({ outcome: 'BYPASSED', bypassId: 'bypass-1', authRequired: true }),
    );
    expect(result).toMatchObject({
      route: 'CASE',
      status: 'DEFERRED',
      reason: 'BYPASS_DEFERRED',
    });
    expect(store.visits.get(VISIT)?.eligibilityState).toBe(EligibilityOutcome.Bypassed);
    assertNoSyntheticCreates(store);
  });

  it('I. canonical sync failure → explicit CANONICAL_ELIGIBILITY_SYNC_FAILED', async () => {
    const store = seedStore();
    store.failVisitUpdate = true;
    const { prisma } = createMockPrisma(store);
    const service = new EligibilityDownstreamHandoffService(prisma as never);
    await expect(service.execute(baseInput())).rejects.toMatchObject({
      code: 'CANONICAL_ELIGIBILITY_SYNC_FAILED',
    });
    await expect(service.execute(baseInput())).rejects.toBeInstanceOf(EligibilityError);
    assertNoSyntheticCreates(store);
  });

  it('J. retry after Prisma sync failure → same check, Visit sync succeeds', async () => {
    const store = seedStore();
    store.failVisitUpdate = true;
    const { prisma } = createMockPrisma(store);
    const service = new EligibilityDownstreamHandoffService(prisma as never);
    await expect(service.execute(baseInput())).rejects.toMatchObject({
      code: 'CANONICAL_ELIGIBILITY_SYNC_FAILED',
    });
    store.failVisitUpdate = false;
    const recovered = await service.execute(baseInput());
    expect(recovered.eligibilityCheckId).toBe(CHECK);
    expect(store.visits.get(VISIT)?.eligibilityReference).toBe(CHECK);
    expect(store.visits.get(VISIT)?.eligibilityState).toBe(EligibilityOutcome.Eligible);
    expect(recovered.route).toBe('CASE');
    expect(recovered.status).toBe('DEFERRED');
  });

  it('K/L/M. claim gate blank/mismatch/exact refs', () => {
    const passingVisit = {
      id: VISIT,
      tenantId: TENANT,
      eligibilityState: EligibilityOutcome.Eligible,
      eligibilityReference: CHECK,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    };
    const base = {
      id: 'c1',
      tenantId: TENANT,
      caseRef: 'x',
      payerId: PAYER,
      coverageId: COVERAGE,
      visitId: VISIT,
      patientId: PATIENT,
      encounterId: null,
      status: 'Approved' as never,
      submissionStatus: 'NotReady' as never,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
      createdBy: '',
      updatedBy: '',
      payer: null as never,
      coverage: null,
      diagnoses: [],
      serviceLines: [],
      documentationQueries: [],
    };

    expect(() =>
      assertCaseEligibilityVerified({
        ...base,
        eligibilityReference: '',
        visit: passingVisit,
      }),
    ).toThrow();

    expect(() =>
      assertCaseEligibilityVerified({
        ...base,
        eligibilityReference: CHECK,
        visit: { ...passingVisit, eligibilityReference: CHECK_B },
      }),
    ).toThrow();

    expect(() =>
      assertCaseEligibilityVerified({
        ...base,
        eligibilityReference: CHECK,
        visit: passingVisit,
      }),
    ).not.toThrow();

    expect(() =>
      assertCaseEligibilityVerified({
        ...base,
        eligibilityReference: CHECK,
        visit: {
          ...passingVisit,
          eligibilityState: EligibilityOutcome.Pending,
        },
      }),
    ).toThrow();
  });

  it('N. old AuthorizationRequest for same Visit but wrong check → NOT reused', async () => {
    const store = seedStore();
    const staleAuth = {
      id: AUTH_OLD,
      tenantId: TENANT,
      deletedAt: null,
      topFactors: [{ eligibilityCheckId: CHECK_B, department: 'Orthopaedics' }],
    };
    store.auths.set(AUTH_OLD, staleAuth);
    store.orders.set('ord-old', {
      id: 'ord-old',
      tenantId: TENANT,
      visitId: VISIT,
      deletedAt: null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      authorizationRequest: staleAuth,
    });
    const { prisma } = createMockPrisma(store);
    const service = new EligibilityDownstreamHandoffService(prisma as never);
    const result = await service.execute(baseInput({ authRequired: true }));
    expect(result).toMatchObject({
      route: 'PREAUTH',
      status: 'DEFERRED',
      reason: 'UNPROVABLE_AUTHORIZATION_CONTEXT',
    });
    expect(result.authorizationRequestId).toBeUndefined();
  });

  it('O. WP-168 Physio E2 never returns Ortho Case', async () => {
    const store = seedStore('Physiotherapy');
    store.cases.set('ortho-case', {
      id: 'ortho-case',
      tenantId: TENANT,
      visitId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      eligibilityReference: CHECK,
      deletedAt: null,
    });
    const { prisma } = createMockPrisma(store);
    const service = new EligibilityDownstreamHandoffService(prisma as never);
    const result = await service.execute(
      baseInput({
        eligibilityCheckId: CHECK_B,
        department: 'Physiotherapy',
        outcome: 'ELIGIBLE',
      }),
    );
    expect(result.caseId).toBeUndefined();
    expect(result.status).toBe('DEFERRED');
    expect(result.eligibilityCheckId).toBe(CHECK_B);
    expect(result.eligibilityCheckId).not.toBe(CHECK);
  });

  it('maps API outcomes to Prisma Visit enum', () => {
    expect(toPrismaVisitEligibilityState('ELIGIBLE')).toBe(EligibilityOutcome.Eligible);
    expect(toPrismaVisitEligibilityState('BYPASSED')).toBe(EligibilityOutcome.Bypassed);
  });

  it('does not reuse Case with different eligibilityReference on same Visit', async () => {
    const store = seedStore();
    store.cases.set('stale', {
      id: 'stale',
      tenantId: TENANT,
      visitId: VISIT,
      eligibilityReference: CHECK_B,
      deletedAt: null,
    });
    const { prisma } = createMockPrisma(store);
    const service = new EligibilityDownstreamHandoffService(prisma as never);
    const result = await service.execute(baseInput());
    expect(result.status).toBe('DEFERRED');
    expect(result.caseId).toBeUndefined();
  });
});
