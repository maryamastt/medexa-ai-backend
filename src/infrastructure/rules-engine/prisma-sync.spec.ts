import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { InMemoryRulesStore } from './catalog';
import { RulesPrismaSync } from './prisma-sync';

const DEMO_TENANT = '00000000-0000-4000-8000-000000000001';
const TENANT_B = '22222222-2222-4222-8222-222222222222';

function ruleRow(tenantId: string) {
  return {
    id: tenantId === DEMO_TENANT
      ? 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'
      : 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
    tenantId,
    code: `RULE-${tenantId.slice(0, 4)}`,
    source: 'Medexa',
    payer: null,
    workflowStep: 'Eligibility',
    scope: '',
    condition: '',
    handling: 'Pass',
    provenance: 'test',
    status: 'Active',
    addedFrom: null,
    effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
    effectiveTo: null,
    deletedAt: null,
    createdBy: 'test',
    updatedBy: 'test',
  };
}

function makePrisma(options: { failRegulatory?: boolean } = {}) {
  let activeTenant: string | null = null;
  const raw = {
    regulatoryRule: {
      findMany: jest.fn(async () => {
        if (options.failRegulatory) throw new Error('regulatory unavailable');
        return [];
      }),
    },
    brvrRule: {
      findMany: jest.fn(async () => [{
        id: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1',
        eclVrId: 'ECL-VR-017',
        object: 'Diagnosis',
        element: 'Type',
        rule: 'Exactly one principal diagnosis',
        transactions: ['Claim.Submission'],
        local: false,
      }]),
    },
    resolutionCategory: {
      findMany: jest.fn(async () => []),
      upsert: jest.fn(async () => ({})),
    },
  };
  const db = {
    rule: {
      findMany: jest.fn(async () => [ruleRow(activeTenant!)]),
    },
    admissionRule: { findMany: jest.fn(async () => []) },
    ruleVersion: {
      findMany: jest.fn(async () => [{
        id: activeTenant === DEMO_TENANT
          ? 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1'
          : 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1',
        ruleId: ruleRow(activeTenant!).id,
        version: 1,
        rulesetVersion: 'v1',
        effectiveDate: new Date('2026-01-01T00:00:00.000Z'),
        effectiveTo: null,
        condition: '',
        outcome: 'Pass',
        reasonCode: '',
        text: 'Pass',
      }]),
    },
    divergence: { findMany: jest.fn(async () => []) },
    divergenceResolution: { findMany: jest.fn(async () => []) },
  };
  const prisma = {
    enabled: true,
    ensureConnected: jest.fn(async () => true),
    raw,
    db,
    runWithTenant: jest.fn(async (scope: { tenantId: string }, fn: () => Promise<unknown>) => {
      activeTenant = scope.tenantId;
      try {
        return await fn();
      } finally {
        activeTenant = null;
      }
    }),
  };
  return { prisma, raw, db, getActiveTenant: () => activeTenant };
}

describe('RulesPrismaSync tenant-safe hydration', () => {
  it('waits for Prisma readiness before seeding or hydrating', async () => {
    const { prisma, raw } = makePrisma();
    let release!: (ready: boolean) => void;
    prisma.ensureConnected.mockImplementationOnce(
      () => new Promise<boolean>((resolve) => { release = resolve; }),
    );
    const sync = new RulesPrismaSync(new InMemoryRulesStore(), prisma as never);

    const startup = sync.onModuleInit();
    await Promise.resolve();
    expect(raw.resolutionCategory.upsert).not.toHaveBeenCalled();
    expect(raw.brvrRule.findMany).not.toHaveBeenCalled();

    release(true);
    await startup;
    expect(raw.resolutionCategory.upsert).toHaveBeenCalled();
    expect(raw.brvrRule.findMany).toHaveBeenCalledTimes(1);
  });

  it('preserves successful global segments when another segment fails', async () => {
    const errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const { prisma } = makePrisma({ failRegulatory: true });
    const store = new InMemoryRulesStore();
    const sync = new RulesPrismaSync(store, prisma as never);

    await sync.onModuleInit();

    expect(store.brvr).toHaveLength(1);
    expect(store.brvr[0]?.eclVrId).toBe('ECL-VR-017');
    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining("Rules catalogue segment 'regulatory_rule' failed"),
    );
    errorLog.mockRestore();
  });

  it('loads every tenant segment only through runWithTenant', async () => {
    const { prisma, db, getActiveTenant } = makePrisma();
    for (const delegate of [
      db.rule.findMany,
      db.admissionRule.findMany,
      db.ruleVersion.findMany,
      db.divergence.findMany,
      db.divergenceResolution.findMany,
    ]) {
      delegate.mockImplementationOnce(async () => {
        expect(getActiveTenant()).toBe(DEMO_TENANT);
        return [];
      });
    }
    const sync = new RulesPrismaSync(new InMemoryRulesStore(), prisma as never);

    await expect(sync.ensureTenantHydrated(DEMO_TENANT)).resolves.toBe(true);

    expect(prisma.runWithTenant).toHaveBeenCalledTimes(5);
    for (const [scope] of prisma.runWithTenant.mock.calls) {
      expect(scope).toMatchObject({ tenantId: DEMO_TENANT, role: 'service' });
    }
  });

  it('hydrates executable demo-tenant rules and versions through the safe path', async () => {
    const { prisma } = makePrisma();
    const store = new InMemoryRulesStore();
    const sync = new RulesPrismaSync(store, prisma as never);

    await expect(sync.ensureTenantHydrated(DEMO_TENANT)).resolves.toBe(true);

    const snapshot = store.snapshot(DEMO_TENANT);
    expect(snapshot.executable.map((rule) => rule.tenantId)).toEqual([DEMO_TENANT]);
    expect(snapshot.versions).toHaveLength(1);
  });

  it('does not expose one tenant rules or versions in another tenant snapshot', async () => {
    const { prisma } = makePrisma();
    const store = new InMemoryRulesStore();
    const sync = new RulesPrismaSync(store, prisma as never);

    await sync.ensureTenantHydrated(DEMO_TENANT);
    await sync.ensureTenantHydrated(TENANT_B);

    const demo = store.snapshot(DEMO_TENANT);
    const other = store.snapshot(TENANT_B);
    expect(demo.executable).toHaveLength(1);
    expect(other.executable).toHaveLength(1);
    expect(demo.executable[0]?.tenantId).toBe(DEMO_TENANT);
    expect(other.executable[0]?.tenantId).toBe(TENANT_B);
    expect(demo.versions[0]?.ruleId).toBe(demo.executable[0]?.id);
    expect(other.versions[0]?.ruleId).toBe(other.executable[0]?.id);
  });

  it('keeps FORCE RLS enabled for all catalog tenant tables', () => {
    const sql = readFileSync(join(
      __dirname,
      '../../../prisma/migrations/20260826000000_enable_rls/migration.sql',
    ), 'utf8');

    for (const table of ['rule', 'admission_rule', 'divergence', 'divergence_resolution']) {
      expect(sql).toContain(`ALTER TABLE "${table}" ENABLE ROW LEVEL SECURITY;`);
      expect(sql).toContain(`ALTER TABLE "${table}" FORCE ROW LEVEL SECURITY;`);
      expect(sql).toContain(`CREATE POLICY "tenant_isolation" ON "${table}"`);
    }
  });
});
