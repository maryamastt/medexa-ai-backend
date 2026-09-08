import { DEMO_EXECUTABLE_RULE_DEFINITIONS } from './demo-rule-definitions';
import { DEMO_RUN_TENANT_ID } from './demo-run.constants';
import { DemoRulesBootstrap } from './demo-rules.bootstrap';

const OTHER_TENANT = '22222222-2222-4222-8222-222222222222';

interface StoredRule {
  id: string;
  tenantId: string;
  code: string;
  [key: string]: unknown;
}

interface StoredVersion {
  id: string;
  ruleId: string;
  version: number;
  [key: string]: unknown;
}

function fakePrisma(initial: {
  rules?: StoredRule[];
  versions?: StoredVersion[];
  brvr?: Array<Record<string, unknown>>;
} = {}) {
  const state = {
    rules: structuredClone(initial.rules ?? []),
    versions: structuredClone(initial.versions ?? []),
    brvr: structuredClone(initial.brvr ?? []),
  };
  let activeTenant: string | null = null;
  const scopes: Array<{ tenantId: string; role?: string }> = [];
  const assertTenantContext = () => {
    expect(activeTenant).toBe(DEMO_RUN_TENANT_ID);
  };
  const db = {
    rule: {
      findUnique: jest.fn(async (args: {
        where: { uniq_rule_tenant_code: { tenantId: string; code: string } };
      }) => {
        assertTenantContext();
        const key = args.where.uniq_rule_tenant_code;
        return state.rules.find((row) => row.tenantId === key.tenantId && row.code === key.code) ?? null;
      }),
      upsert: jest.fn(async (args: {
        where: { uniq_rule_tenant_code: { tenantId: string; code: string } };
        create: StoredRule;
        update: Record<string, never>;
      }) => {
        assertTenantContext();
        expect(args.update).toEqual({});
        const key = args.where.uniq_rule_tenant_code;
        const existing = state.rules.find(
          (row) => row.tenantId === key.tenantId && row.code === key.code,
        );
        if (existing) return existing;
        const created = structuredClone(args.create);
        state.rules.push(created);
        return created;
      }),
    },
    ruleVersion: {
      findFirst: jest.fn(async (args: {
        where: { ruleId: string; version: number; rule: { tenantId: string } };
      }) => {
        assertTenantContext();
        expect(args.where.rule.tenantId).toBe(DEMO_RUN_TENANT_ID);
        const parent = state.rules.find(
          (row) => row.id === args.where.ruleId && row.tenantId === args.where.rule.tenantId,
        );
        if (!parent) return null;
        return state.versions.find(
          (row) => row.ruleId === args.where.ruleId && row.version === args.where.version,
        ) ?? null;
      }),
      upsert: jest.fn(async (args: {
        where: { uniq_rule_version: { ruleId: string; version: number } };
        create: StoredVersion;
        update: Record<string, never>;
      }) => {
        assertTenantContext();
        expect(args.update).toEqual({});
        const key = args.where.uniq_rule_version;
        const existing = state.versions.find(
          (row) => row.ruleId === key.ruleId && row.version === key.version,
        );
        if (existing) return existing;
        const created = structuredClone(args.create);
        state.versions.push(created);
        return created;
      }),
    },
  };
  const prisma = {
    runWithTenant: jest.fn(async (
      scope: { tenantId: string; role?: string },
      fn: () => Promise<unknown>,
    ) => {
      scopes.push(scope);
      activeTenant = scope.tenantId;
      try {
        return await fn();
      } finally {
        activeTenant = null;
      }
    }),
    get db() {
      if (!activeTenant) throw new Error('tenant context required');
      return db;
    },
  };
  return { prisma, db, state, scopes };
}

describe('DemoRulesBootstrap', () => {
  it('uses the exact deterministic rule and version definitions from the demo seed', () => {
    expect(DEMO_EXECUTABLE_RULE_DEFINITIONS).toEqual([
      expect.objectContaining({
        id: 'deee0010-0000-4000-8000-000000000000',
        tenantId: DEMO_RUN_TENANT_ID,
        code: 'DEMO-ELIG-001',
        handling: 'Pass if eligible',
        procedureCodes: ['99213'],
        effectiveFrom: '2026-01-01',
        version: expect.objectContaining({
          id: 'deeee001-1000-4000-8000-000000000000',
          version: 1,
          outcome: 'Pass',
          reasonCode: 'ELIGIBLE',
        }),
      }),
      expect.objectContaining({
        id: 'deea0010-0000-4000-8000-000000000000',
        tenantId: DEMO_RUN_TENANT_ID,
        code: 'DEMO-PA-001',
        handling: 'Flag for review when auth required',
        procedureCodes: ['99213'],
        effectiveFrom: '2026-01-01',
        version: expect.objectContaining({
          id: 'deeea001-1000-4000-8000-000000000000',
          version: 1,
          outcome: 'Pass',
          reasonCode: 'AUTH_APPROVED',
        }),
      }),
    ]);
  });

  it('creates exactly two rules and two v1 versions for an empty demo tenant', async () => {
    const { prisma, state } = fakePrisma();
    const result = await new DemoRulesBootstrap(prisma as never).run({ apply: true });

    expect(result).toMatchObject({ rulesCreated: 2, versionsCreated: 2 });
    expect(state.rules.filter((row) => row.tenantId === DEMO_RUN_TENANT_ID)).toHaveLength(2);
    expect(state.versions).toHaveLength(2);
  });

  it('is idempotent when applied repeatedly', async () => {
    const { prisma, state } = fakePrisma();
    const bootstrap = new DemoRulesBootstrap(prisma as never);

    await bootstrap.run({ apply: true });
    const second = await bootstrap.run({ apply: true });

    expect(second).toMatchObject({ rulesCreated: 0, versionsCreated: 0 });
    expect(state.rules.filter((row) => row.tenantId === DEMO_RUN_TENANT_ID)).toHaveLength(2);
    expect(state.versions).toHaveLength(2);
  });

  it('does not destructively overwrite existing matching rows', async () => {
    const definition = DEMO_EXECUTABLE_RULE_DEFINITIONS[0];
    const existingRule: StoredRule = {
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      tenantId: DEMO_RUN_TENANT_ID,
      code: definition.code,
      handling: 'Owner-maintained handling',
    };
    const existingVersion: StoredVersion = {
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      ruleId: existingRule.id,
      version: 1,
      text: 'Owner-maintained version text',
    };
    const { prisma, state } = fakePrisma({
      rules: [existingRule],
      versions: [existingVersion],
    });

    await new DemoRulesBootstrap(prisma as never).run({ apply: true });

    expect(state.rules.find((row) => row.id === existingRule.id)).toEqual(existingRule);
    expect(state.versions.find((row) => row.id === existingVersion.id)).toEqual(existingVersion);
  });

  it('leaves other-tenant rules and BRVR data untouched', async () => {
    const otherRule: StoredRule = {
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      tenantId: OTHER_TENANT,
      code: 'OTHER-RULE',
      handling: 'untouched',
    };
    const brvr = [{ id: 'brvr-1', rule: 'untouched' }];
    const { prisma, state } = fakePrisma({ rules: [otherRule], brvr });

    await new DemoRulesBootstrap(prisma as never).run({ apply: true });

    expect(state.rules.find((row) => row.tenantId === OTHER_TENANT)).toEqual(otherRule);
    expect(state.brvr).toEqual(brvr);
  });

  it('defaults operationally to read-only behavior and preserves tenant context', async () => {
    const { prisma, db, state, scopes } = fakePrisma();

    const result = await new DemoRulesBootstrap(prisma as never).run({ apply: false });

    expect(result.items.every((item) => item.rule === 'missing' && item.version === 'missing')).toBe(true);
    expect(state.rules).toHaveLength(0);
    expect(state.versions).toHaveLength(0);
    expect(db.rule.upsert).not.toHaveBeenCalled();
    expect(db.ruleVersion.upsert).not.toHaveBeenCalled();
    expect(scopes).toEqual([{ tenantId: DEMO_RUN_TENANT_ID, role: 'service' }]);
  });
});

