import {
  assertRcmProductionMockSeedAllowed,
  isRcmProductionMockSeedAllowed,
  rcmEligibilityFixtureScenarios,
  RCM_ELIGIBILITY_SCENARIO_KEYS,
  RCM_PRODUCTION_MOCK_SEED_ENV,
  seedRcmEligibilityProductionMock,
  type RcmEligibilityMockPrisma,
} from './rcm-eligibility-production-mock.seed';

describe('RCM Eligibility production-mock importer', () => {
  it('exposes exactly scenarios 001/002/025/026 from in-repo QA fixture SoT', () => {
    const scenarios = rcmEligibilityFixtureScenarios();
    expect(scenarios.map((s) => s.key).sort()).toEqual(
      [...RCM_ELIGIBILITY_SCENARIO_KEYS].sort(),
    );
    const byKey = Object.fromEntries(
      scenarios.map((s) => [s.key, s.rcmReference]),
    );
    expect(byKey.NOT_ELIGIBLE).toContain('RCM-SCN-001');
    expect(byKey.ELIGIBLE).toContain('RCM-SCN-002');
    expect(byKey.AMBIGUOUS).toContain('RCM-SCN-025');
    expect(byKey.EMERGENCY_BYPASS).toContain('RCM-SCN-026');
  });

  it('documents eligibility-qa-scenarios.ts as in-repo SoT (no external JSON)', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs') as typeof import('fs');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require('path') as typeof import('path');
    const seedPath = path.join(__dirname, 'rcm-eligibility-production-mock.seed.ts');
    const source = fs.readFileSync(seedPath, 'utf8');
    expect(source).toMatch(/eligibility-qa-scenarios\.ts/);
    expect(source).toMatch(/There is NO separate production RCM JSON fixture/);
    expect(source).not.toMatch(/JSON\.parse\(.*rcm.*fixture/i);
  });

  it('does not allow seed without RCM_PRODUCTION_MOCK_SEED', () => {
    expect(isRcmProductionMockSeedAllowed({})).toBe(false);
    expect(() => assertRcmProductionMockSeedAllowed({})).toThrow(
      /RCM Eligibility production-mock seed is disabled/,
    );
  });

  it('normal prisma seed path without flag performs no RCM writes', async () => {
    const creates = { visit: 0, check: 0 };
    const prisma: RcmEligibilityMockPrisma = {
      $transaction: async () => {
        throw new Error('should not run');
      },
    };
    await expect(
      seedRcmEligibilityProductionMock(prisma, {}),
    ).rejects.toThrow(/disabled/);
    expect(creates.visit).toBe(0);
    expect(creates.check).toBe(0);
  });

  it('loads outcomes and is idempotent on second run', async () => {
    const counts = {
      tenant: 0,
      role: 0,
      user: 0,
      userRole: 0,
      facility: 0,
      payer: 0,
      patient: 0,
      coverage: 0,
      visit: 0,
      check: 0,
      review: 0,
      bypass: 0,
    };
    const store = {
      tenants: new Map<string, { id: string; slug: string }>(),
      roles: new Map<string, { id: string; key: string; scopes: unknown }>(),
      users: new Map<string, { id: string; tenantId: string; cognitoSub: string }>(),
      userRoles: new Set<string>(),
      facilities: new Map<string, { id: string }>(),
      payers: new Map<string, { id: string; payerCode: string }>(),
      patients: new Map<string, { id: string; mrn: string }>(),
      coverages: new Map<string, { id: string }>(),
      visits: new Map<string, { id: string; departmentKey: string }>(),
      checks: new Map<string, { id: string; idempotencyKey: string }>(),
      reviews: new Map<string, { id: string }>(),
      bypasses: new Map<string, { id: string }>(),
    };

    const tx = {
      tenant: {
        findUnique: async ({ where }: { where: { id?: string; slug?: string } }) => {
          if (where.id) return store.tenants.get(where.id) ?? null;
          if (where.slug) {
            return [...store.tenants.values()].find((t) => t.slug === where.slug) ?? null;
          }
          return null;
        },
        create: async ({ data }: { data: Record<string, unknown> }) => {
          counts.tenant += 1;
          const row = { id: String(data.id), slug: String(data.slug) };
          store.tenants.set(row.id, row);
          return row;
        },
      },
      role: {
        findUnique: async ({ where }: { where: { key: string } }) =>
          [...store.roles.values()].find((r) => r.key === where.key) ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          counts.role += 1;
          const row = { id: `role-${counts.role}`, key: String(data.key), scopes: data.scopes };
          store.roles.set(row.id, row);
          return row;
        },
      },
      appUser: {
        findUnique: async ({ where }: { where: { cognitoSub: string } }) =>
          [...store.users.values()].find((u) => u.cognitoSub === where.cognitoSub) ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          counts.user += 1;
          const row = {
            id: String(data.id),
            tenantId: String(data.tenantId),
            cognitoSub: String(data.cognitoSub),
          };
          store.users.set(row.id, row);
          return row;
        },
      },
      userRole: {
        findUnique: async ({
          where,
        }: {
          where: { uniq_user_role: { tenantId: string; userId: string; roleId: string } };
        }) => {
          const key = `${where.uniq_user_role.tenantId}|${where.uniq_user_role.userId}|${where.uniq_user_role.roleId}`;
          return store.userRoles.has(key) ? { id: key } : null;
        },
        create: async ({ data }: { data: Record<string, unknown> }) => {
          counts.userRole += 1;
          const key = `${data.tenantId}|${data.userId}|${data.roleId}`;
          store.userRoles.add(key);
          return { id: key };
        },
      },
      facility: {
        findFirst: async ({ where }: { where: Record<string, unknown> }) => {
          const id = [...store.facilities.keys()][0];
          return where.code ? store.facilities.get(id) ?? null : null;
        },
        create: async ({ data }: { data: Record<string, unknown> }) => {
          counts.facility += 1;
          const row = { id: String(data.id) };
          store.facilities.set(row.id, row);
          return row;
        },
      },
      payer: {
        findFirst: async ({ where }: { where: Record<string, unknown> }) =>
          [...store.payers.values()].find((p) => p.payerCode === where.payerCode) ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          counts.payer += 1;
          const row = { id: String(data.id), payerCode: String(data.payerCode) };
          store.payers.set(row.id, row);
          return row;
        },
      },
      patient: {
        findFirst: async ({ where }: { where: Record<string, unknown> }) =>
          [...store.patients.values()].find((p) => p.mrn === where.mrn) ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          counts.patient += 1;
          const row = { id: String(data.id), mrn: String(data.mrn) };
          store.patients.set(row.id, row);
          return row;
        },
      },
      coverage: {
        findFirst: async ({ where }: { where: Record<string, unknown> }) => {
          for (const row of store.coverages.values()) {
            if (row) return row;
          }
          void where;
          return null;
        },
        create: async ({ data }: { data: Record<string, unknown> }) => {
          counts.coverage += 1;
          const row = { id: String(data.id) };
          store.coverages.set(row.id, row);
          return row;
        },
      },
      visit: {
        findFirst: async ({ where }: { where: Record<string, unknown> }) =>
          [...store.visits.values()].find(
            (v) => v.departmentKey === where.departmentKey,
          ) ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          counts.visit += 1;
          const row = {
            id: String(data.id),
            departmentKey: String(data.departmentKey),
          };
          store.visits.set(row.id, row);
          return row;
        },
        update: async ({ where }: { where: { id: string }; data: Record<string, unknown> }) =>
          store.visits.get(where.id)!,
      },
      eligibilityCheck: {
        findFirst: async ({ where }: { where: Record<string, unknown> }) =>
          [...store.checks.values()].find(
            (c) => c.idempotencyKey === where.idempotencyKey,
          ) ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          counts.check += 1;
          const row = {
            id: String(data.id),
            idempotencyKey: String(data.idempotencyKey),
          };
          store.checks.set(row.id, row);
          return row;
        },
      },
      eligibilityReview: {
        findFirst: async ({ where }: { where: Record<string, unknown> }) =>
          store.reviews.get(String(where.eligibilityCheckId)) ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          counts.review += 1;
          const row = { id: String(data.id) };
          store.reviews.set(String(data.eligibilityCheckId), row);
          return row;
        },
      },
      eligibilityBypass: {
        findFirst: async ({ where }: { where: Record<string, unknown> }) =>
          store.bypasses.get(String(where.bypassCheckId)) ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          counts.bypass += 1;
          const row = { id: String(data.id) };
          store.bypasses.set(String(data.bypassCheckId), row);
          return row;
        },
      },
    };

    const prisma: RcmEligibilityMockPrisma = {
      $transaction: async (fn) => fn(tx as never),
    };

    const env = { [RCM_PRODUCTION_MOCK_SEED_ENV]: 'true' } as NodeJS.ProcessEnv;
    const first = await seedRcmEligibilityProductionMock(prisma, env);
    expect(first.scenarios).toHaveLength(4);
    const byKey = Object.fromEntries(first.scenarios.map((s) => [s.key, s]));
    expect(byKey.NOT_ELIGIBLE.outcome).toBe('NOT_ELIGIBLE');
    expect(byKey.ELIGIBLE.outcome).toBe('ELIGIBLE');
    expect(byKey.AMBIGUOUS.outcome).toBe('AMBIGUOUS');
    expect(byKey.EMERGENCY_BYPASS.outcome).toBe('BYPASSED');
    expect(counts.review).toBe(1);
    expect(counts.bypass).toBe(1);
    const afterFirst = { ...counts };

    const second = await seedRcmEligibilityProductionMock(prisma, env);
    expect(second.scenarios).toHaveLength(4);
    expect(counts).toEqual(afterFirst);
    expect(second.scenarios.every((s) => !s.created.check && !s.created.visit)).toBe(
      true,
    );
  });
});
