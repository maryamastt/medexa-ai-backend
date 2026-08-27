import { EligibilityOutcome } from '@prisma/client';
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

type Store = {
  visits: Map<string, Record<string, unknown>>;
  cases: Map<string, Record<string, unknown>>;
  encounters: Map<string, Record<string, unknown>>;
  notes: Map<string, Record<string, unknown>>;
  orders: Map<string, Record<string, unknown>>;
  auths: Map<string, Record<string, unknown>>;
  cpts: Set<string>;
  users: Map<string, Record<string, unknown>>;
  checks: Map<string, Record<string, unknown>>;
  createCounts: Record<string, number>;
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
      }) => {
        const row = store.visits.get(where.id)!;
        Object.assign(row, data);
        return row;
      },
    },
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
      create: async ({ data }: { data: Record<string, unknown> }) => {
        store.createCounts.case += 1;
        const row = { id: `case-${store.createCounts.case}`, ...data };
        store.cases.set(String(row.id), row);
        return row;
      },
    },
    encounter: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        for (const row of store.encounters.values()) {
          if (row.tenantId === where.tenantId && row.visitId === where.visitId) {
            return row;
          }
        }
        return null;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        store.createCounts.encounter += 1;
        const row = { id: `enc-${store.createCounts.encounter}`, ...data };
        store.encounters.set(String(row.id), row);
        return row;
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => {
        const row = store.encounters.get(where.id)!;
        Object.assign(row, data);
        return row;
      },
    },
    consultationNote: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        for (const row of store.notes.values()) {
          if (row.tenantId === where.tenantId && row.visitId === where.visitId) {
            return row;
          }
        }
        return null;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        store.createCounts.note += 1;
        const row = { id: `note-${store.createCounts.note}`, ...data };
        store.notes.set(String(row.id), row);
        return row;
      },
    },
    serviceOrder: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        for (const row of store.orders.values()) {
          if (row.tenantId !== where.tenantId || row.visitId !== where.visitId) {
            continue;
          }
          if (where.authRequestId && (where.authRequestId as { not: null }).not === null) {
            if (row.authRequestId) return row;
            continue;
          }
          if (where.code && row.code !== where.code) continue;
          return row;
        }
        return null;
      },
      create: async ({ data }: { data: Record<string, unknown> }) => {
        store.createCounts.order += 1;
        const row = { id: `ord-${store.createCounts.order}`, authRequestId: null, ...data };
        store.orders.set(String(row.id), row);
        return row;
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => {
        const row = store.orders.get(where.id)!;
        Object.assign(row, data);
        return row;
      },
    },
    authorizationRequest: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        store.createCounts.auth += 1;
        const row = { id: `auth-${store.createCounts.auth}`, ...data };
        store.auths.set(String(row.id), row);
        return row;
      },
    },
    dictCpt: {
      upsert: async ({
        where,
        create,
      }: {
        where: { code: string };
        create: Record<string, unknown>;
      }) => {
        store.cpts.add(where.code);
        return { code: where.code, ...create };
      },
    },
    appUser: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) =>
        store.users.get(String(where.id)) ?? null,
    },
    eligibilityCheck: {
      updateMany: async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        const row = store.checks.get(String(where.id));
        if (row) Object.assign(row, data);
        return { count: row ? 1 : 0 };
      },
    },
  };

  const prisma = {
    $transaction: async <T>(fn: (client: typeof tx) => Promise<T>) => fn(tx),
    visit: tx.visit,
    case: tx.case,
  };

  return { prisma, tx };
}

function seedStore(department = 'Orthopaedics'): Store {
  const store: Store = {
    visits: new Map(),
    cases: new Map(),
    encounters: new Map(),
    notes: new Map(),
    orders: new Map(),
    auths: new Map(),
    cpts: new Set(),
    users: new Map([[USER, { id: USER, tenantId: TENANT }]]),
    checks: new Map([[CHECK, { id: CHECK, tenantId: TENANT }]]),
    createCounts: { case: 0, encounter: 0, note: 0, order: 0, auth: 0 },
  };
  store.visits.set(VISIT, {
    id: VISIT,
    tenantId: TENANT,
    department,
    eligibilityState: EligibilityOutcome.Pending,
    eligibilityReference: null,
    checkedInById: USER,
    deletedAt: null,
  });
  return store;
}

describe('EligibilityDownstreamHandoffService', () => {
  const originalUrl = process.env.DATABASE_URL;

  beforeEach(() => {
    process.env.DATABASE_URL = 'postgresql://local/test';
  });

  afterAll(() => {
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
  });

  it('ELIGIBLE + no auth → Case with eligibilityReference = check id', async () => {
    const store = seedStore();
    const { prisma } = createMockPrisma(store);
    const service = new EligibilityDownstreamHandoffService(prisma as never);
    const result = await service.execute(baseInput({ authRequired: false }));
    expect(result.route).toBe('CASE');
    expect(result.caseId).toBeTruthy();
    expect(store.cases.get(result.caseId!)?.eligibilityReference).toBe(CHECK);
    expect(store.visits.get(VISIT)?.eligibilityState).toBe(EligibilityOutcome.Eligible);
    expect(store.visits.get(VISIT)?.eligibilityReference).toBe(CHECK);
  });

  it('ELIGIBLE + auth required → AuthorizationRequest created', async () => {
    const store = seedStore();
    const { prisma } = createMockPrisma(store);
    const service = new EligibilityDownstreamHandoffService(prisma as never);
    const result = await service.execute(baseInput({ authRequired: true }));
    expect(result.route).toBe('PREAUTH');
    expect(result.authorizationRequestId).toBeTruthy();
    expect(store.createCounts.auth).toBe(1);
    expect(store.createCounts.case).toBe(0);
  });

  it('NOT_ELIGIBLE / AMBIGUOUS / PENDING block Case and PreAuth', async () => {
    for (const [outcome, route] of [
      ['NOT_ELIGIBLE', 'BLOCKED'],
      ['AMBIGUOUS', 'REVIEW'],
      ['PENDING', 'BLOCKED'],
    ] as const) {
      const store = seedStore();
      const { prisma } = createMockPrisma(store);
      const service = new EligibilityDownstreamHandoffService(prisma as never);
      const result = await service.execute(baseInput({ outcome }));
      expect(result.route).toBe(route);
      expect(result.caseId).toBeUndefined();
      expect(result.authorizationRequestId).toBeUndefined();
      expect(store.createCounts.case).toBe(0);
      expect(store.createCounts.auth).toBe(0);
      expect(store.visits.get(VISIT)?.eligibilityReference).toBe(CHECK);
    }
  });

  it('BYPASSED → CASE with audit retained on Visit reference', async () => {
    const store = seedStore();
    const { prisma } = createMockPrisma(store);
    const service = new EligibilityDownstreamHandoffService(prisma as never);
    const result = await service.execute(
      baseInput({ outcome: 'BYPASSED', bypassId: 'bypass-1', authRequired: true }),
    );
    expect(result.route).toBe('CASE');
    expect(result.caseId).toBeTruthy();
    expect(store.visits.get(VISIT)?.eligibilityState).toBe(EligibilityOutcome.Bypassed);
    expect(store.cases.get(result.caseId!)?.agentDecision).toBe('BYPASS');
  });

  it('retry is idempotent for Case and PreAuth', async () => {
    const store = seedStore();
    const { prisma } = createMockPrisma(store);
    const service = new EligibilityDownstreamHandoffService(prisma as never);
    const first = await service.execute(baseInput({ authRequired: false }));
    const second = await service.execute(baseInput({ authRequired: false }));
    expect(second.reused).toBe(true);
    expect(second.caseId).toBe(first.caseId);
    expect(store.createCounts.case).toBe(1);

    const store2 = seedStore();
    const mock2 = createMockPrisma(store2);
    const service2 = new EligibilityDownstreamHandoffService(mock2.prisma as never);
    const p1 = await service2.execute(baseInput({ authRequired: true }));
    const p2 = await service2.execute(baseInput({ authRequired: true }));
    expect(p2.reused).toBe(true);
    expect(p2.authorizationRequestId).toBe(p1.authorizationRequestId);
    expect(store2.createCounts.auth).toBe(1);
  });

  it('WP-168: Visit2 handoff never uses E1', async () => {
    const store = seedStore('Physiotherapy');
    store.checks.set(CHECK_B, { id: CHECK_B, tenantId: TENANT });
    const { prisma } = createMockPrisma(store);
    const service = new EligibilityDownstreamHandoffService(prisma as never);
    const result = await service.execute(
      baseInput({
        eligibilityCheckId: CHECK_B,
        department: 'Physiotherapy',
        outcome: 'ELIGIBLE',
      }),
    );
    expect(result.eligibilityCheckId).toBe(CHECK_B);
    expect(result.eligibilityCheckId).not.toBe(CHECK);
    expect(store.cases.get(result.caseId!)?.eligibilityReference).toBe(CHECK_B);
  });

  it('maps API outcomes to Prisma Visit enum (store consistency)', () => {
    expect(toPrismaVisitEligibilityState('ELIGIBLE')).toBe(EligibilityOutcome.Eligible);
    expect(toPrismaVisitEligibilityState('NOT_ELIGIBLE')).toBe(
      EligibilityOutcome.NotEligible,
    );
    expect(toPrismaVisitEligibilityState('BYPASSED')).toBe(EligibilityOutcome.Bypassed);
  });

  it('claim assembly gate accepts synced Prisma Visit state and matching reference', () => {
    expect(() =>
      assertCaseEligibilityVerified({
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
        eligibilityReference: CHECK,
        visit: {
          id: VISIT,
          tenantId: TENANT,
          eligibilityState: EligibilityOutcome.Eligible,
          eligibilityReference: CHECK,
          createdAt: new Date(),
          updatedAt: new Date(),
          deletedAt: null,
        },
        diagnoses: [],
        serviceLines: [],
        documentationQueries: [],
      }),
    ).not.toThrow();
  });

  it('claim assembly gate blocks department reference mismatch', () => {
    expect(() =>
      assertCaseEligibilityVerified({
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
        eligibilityReference: CHECK,
        visit: {
          id: VISIT,
          tenantId: TENANT,
          eligibilityState: EligibilityOutcome.Eligible,
          eligibilityReference: CHECK_B,
          createdAt: new Date(),
          updatedAt: new Date(),
          deletedAt: null,
        },
        diagnoses: [],
        serviceLines: [],
        documentationQueries: [],
      }),
    ).toThrow();
  });
});
