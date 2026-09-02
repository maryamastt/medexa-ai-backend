import {
  ALLOW_ELIGIBILITY_QA_SEED_ENV,
  ELIGIBILITY_QA_CANONICAL_COGNITO_SUB,
  ELIGIBILITY_QA_CANONICAL_ROLE_KEY,
  ELIGIBILITY_QA_CANONICAL_ROLE_NAME,
  ELIGIBILITY_QA_CANONICAL_ROLE_SCOPES,
  ELIGIBILITY_QA_CANONICAL_TENANT_ID,
  ELIGIBILITY_QA_CANONICAL_TENANT_SLUG,
  ELIGIBILITY_QA_CANONICAL_USER_EMAIL,
  ELIGIBILITY_QA_MODE_ENV,
} from './eligibility-qa-canonical-identity.constants';
import {
  assertEligibilityQaCanonicalSeedAllowed,
  EligibilityQaCanonicalSeedDisabledError,
  EligibilityQaCanonicalSeedError,
  isEligibilityQaCanonicalSeedAllowed,
  parseRoleScopes,
  seedEligibilityQaCanonicalIdentity,
  type EligibilityQaCanonicalPrisma,
  type EligibilityQaCanonicalPrismaTx,
} from './eligibility-qa-canonical-identity.seeder';

type Store = {
  tenants: Map<string, {
    id: string;
    slug: string;
    name: string;
    status: string;
    deletedAt: Date | null;
  }>;
  tenantsBySlug: Map<string, string>;
  roles: Map<string, {
    id: string;
    key: string;
    name: string;
    scopes: string[];
  }>;
  users: Map<string, {
    id: string;
    tenantId: string;
    cognitoSub: string;
    email: string;
    displayName: string;
    status: string;
    deletedAt: Date | null;
  }>;
  userRoles: Map<string, {
    id: string;
    tenantId: string;
    userId: string;
    roleId: string;
  }>;
  createCounts: {
    tenant: number;
    role: number;
    appUser: number;
    userRole: number;
  };
};

function urKey(tenantId: string, userId: string, roleId: string): string {
  return `${tenantId}|${userId}|${roleId}`;
}

function createMockPrisma(store: Store): EligibilityQaCanonicalPrisma {
  const tx: EligibilityQaCanonicalPrismaTx = {
    tenant: {
      findUnique: async ({ where }) => {
        if (where.id) {
          return store.tenants.get(where.id) ?? null;
        }
        if (where.slug) {
          const id = store.tenantsBySlug.get(where.slug);
          return id ? store.tenants.get(id) ?? null : null;
        }
        return null;
      },
      create: async ({ data }) => {
        store.createCounts.tenant += 1;
        const row = {
          id: data.id,
          slug: data.slug,
          name: data.name,
          status: data.status,
          deletedAt: null,
        };
        store.tenants.set(row.id, row);
        store.tenantsBySlug.set(row.slug, row.id);
        return row;
      },
    },
    role: {
      findUnique: async ({ where }) => {
        for (const role of store.roles.values()) {
          if (role.key === where.key) return role;
        }
        return null;
      },
      create: async ({ data }) => {
        store.createCounts.role += 1;
        const row = {
          id: `role-${store.createCounts.role}`,
          key: data.key,
          name: data.name,
          scopes: [...data.scopes],
        };
        store.roles.set(row.id, row);
        return row;
      },
      update: async ({ where, data }) => {
        const role = store.roles.get(where.id);
        if (!role) throw new Error('role missing');
        if (data.name != null) role.name = data.name;
        if (data.scopes != null) role.scopes = [...data.scopes];
        return role;
      },
    },
    appUser: {
      findUnique: async ({ where }) => {
        for (const user of store.users.values()) {
          if (user.cognitoSub === where.cognitoSub) return user;
        }
        return null;
      },
      create: async ({ data }) => {
        store.createCounts.appUser += 1;
        const row = {
          id: `user-${store.createCounts.appUser}`,
          tenantId: data.tenantId,
          cognitoSub: data.cognitoSub,
          email: data.email,
          displayName: data.displayName,
          status: data.status,
          deletedAt: null,
        };
        store.users.set(row.id, row);
        return row;
      },
      update: async ({ where, data }) => {
        const user = store.users.get(where.id);
        if (!user) throw new Error('user missing');
        if (data.email != null) user.email = data.email;
        if (data.displayName != null) user.displayName = data.displayName;
        if (data.status != null) user.status = data.status;
        if (data.deletedAt !== undefined) user.deletedAt = data.deletedAt;
        return user;
      },
    },
    userRole: {
      findUnique: async ({ where }) => {
        const key = urKey(
          where.uniq_user_role.tenantId,
          where.uniq_user_role.userId,
          where.uniq_user_role.roleId,
        );
        return store.userRoles.get(key) ?? null;
      },
      create: async ({ data }) => {
        store.createCounts.userRole += 1;
        const row = {
          id: `ur-${store.createCounts.userRole}`,
          tenantId: data.tenantId,
          userId: data.userId,
          roleId: data.roleId,
        };
        store.userRoles.set(
          urKey(row.tenantId, row.userId, row.roleId),
          row,
        );
        return row;
      },
    },
  };

  return {
    $transaction: async (fn) => fn(tx),
  };
}

function emptyStore(): Store {
  return {
    tenants: new Map(),
    tenantsBySlug: new Map(),
    roles: new Map(),
    users: new Map(),
    userRoles: new Map(),
    createCounts: { tenant: 0, role: 0, appUser: 0, userRole: 0 },
  };
}

const enabledEnv = {
  [ELIGIBILITY_QA_MODE_ENV]: 'true',
  [ALLOW_ELIGIBILITY_QA_SEED_ENV]: 'true',
} as NodeJS.ProcessEnv;

describe('Eligibility QA canonical identity seeder', () => {
  it('does not allow seed when ELIGIBILITY_QA_MODE is missing', () => {
    expect(
      isEligibilityQaCanonicalSeedAllowed({
        [ALLOW_ELIGIBILITY_QA_SEED_ENV]: 'true',
      }),
    ).toBe(false);
    expect(() =>
      assertEligibilityQaCanonicalSeedAllowed({
        [ALLOW_ELIGIBILITY_QA_SEED_ENV]: 'true',
      }),
    ).toThrow(EligibilityQaCanonicalSeedDisabledError);
  });

  it('does not allow seed when ALLOW_ELIGIBILITY_QA_SEED is missing', () => {
    expect(
      isEligibilityQaCanonicalSeedAllowed({
        [ELIGIBILITY_QA_MODE_ENV]: 'true',
      }),
    ).toBe(false);
    expect(() =>
      assertEligibilityQaCanonicalSeedAllowed({
        [ELIGIBILITY_QA_MODE_ENV]: 'true',
      }),
    ).toThrow(EligibilityQaCanonicalSeedDisabledError);
  });

  it('performs no writes when ELIGIBILITY_QA_MODE is missing', async () => {
    const store = emptyStore();
    const prisma = createMockPrisma(store);
    await expect(
      seedEligibilityQaCanonicalIdentity(prisma, {
        [ALLOW_ELIGIBILITY_QA_SEED_ENV]: 'true',
      }),
    ).rejects.toThrow(EligibilityQaCanonicalSeedDisabledError);
    expect(store.createCounts).toEqual({
      tenant: 0,
      role: 0,
      appUser: 0,
      userRole: 0,
    });
  });

  it('performs no writes when ALLOW_ELIGIBILITY_QA_SEED is missing', async () => {
    const store = emptyStore();
    const prisma = createMockPrisma(store);
    await expect(
      seedEligibilityQaCanonicalIdentity(prisma, {
        [ELIGIBILITY_QA_MODE_ENV]: 'true',
      }),
    ).rejects.toThrow(EligibilityQaCanonicalSeedDisabledError);
    expect(store.createCounts).toEqual({
      tenant: 0,
      role: 0,
      appUser: 0,
      userRole: 0,
    });
  });

  it('uses the fixed tenant UUID on create', async () => {
    const store = emptyStore();
    const result = await seedEligibilityQaCanonicalIdentity(
      createMockPrisma(store),
      enabledEnv,
    );
    expect(result.tenantId).toBe(ELIGIBILITY_QA_CANONICAL_TENANT_ID);
    expect(result.tenantCreated).toBe(true);
    expect(store.tenants.get(ELIGIBILITY_QA_CANONICAL_TENANT_ID)?.slug).toBe(
      ELIGIBILITY_QA_CANONICAL_TENANT_SLUG,
    );
  });

  it('reuses an existing matching tenant', async () => {
    const store = emptyStore();
    store.tenants.set(ELIGIBILITY_QA_CANONICAL_TENANT_ID, {
      id: ELIGIBILITY_QA_CANONICAL_TENANT_ID,
      slug: ELIGIBILITY_QA_CANONICAL_TENANT_SLUG,
      name: 'Eligibility QA',
      status: 'ACTIVE',
      deletedAt: null,
    });
    store.tenantsBySlug.set(
      ELIGIBILITY_QA_CANONICAL_TENANT_SLUG,
      ELIGIBILITY_QA_CANONICAL_TENANT_ID,
    );

    const result = await seedEligibilityQaCanonicalIdentity(
      createMockPrisma(store),
      enabledEnv,
    );
    expect(result.tenantCreated).toBe(false);
    expect(store.createCounts.tenant).toBe(0);
    expect(result.tenantId).toBe(ELIGIBILITY_QA_CANONICAL_TENANT_ID);
  });

  it('fails when same slug exists under a different UUID', async () => {
    const store = emptyStore();
    const otherId = '11111111-1111-4111-8111-111111111111';
    store.tenants.set(otherId, {
      id: otherId,
      slug: ELIGIBILITY_QA_CANONICAL_TENANT_SLUG,
      name: 'Other',
      status: 'ACTIVE',
      deletedAt: null,
    });
    store.tenantsBySlug.set(ELIGIBILITY_QA_CANONICAL_TENANT_SLUG, otherId);

    await expect(
      seedEligibilityQaCanonicalIdentity(createMockPrisma(store), enabledEnv),
    ).rejects.toThrow(/slug .* already exists under different id/);
    expect(store.createCounts.tenant).toBe(0);
  });

  it('fails when fixed UUID exists with incompatible slug', async () => {
    const store = emptyStore();
    store.tenants.set(ELIGIBILITY_QA_CANONICAL_TENANT_ID, {
      id: ELIGIBILITY_QA_CANONICAL_TENANT_ID,
      slug: 'wrong-slug',
      name: 'Eligibility QA',
      status: 'ACTIVE',
      deletedAt: null,
    });

    await expect(
      seedEligibilityQaCanonicalIdentity(createMockPrisma(store), enabledEnv),
    ).rejects.toThrow(/incompatible slug/);
  });

  it('fails when cognito_sub exists under another tenant', async () => {
    const store = emptyStore();
    store.users.set('u1', {
      id: 'u1',
      tenantId: '22222222-2222-4222-8222-222222222222',
      cognitoSub: ELIGIBILITY_QA_CANONICAL_COGNITO_SUB,
      email: ELIGIBILITY_QA_CANONICAL_USER_EMAIL,
      displayName: 'Eligibility QA Reviewer',
      status: 'ACTIVE',
      deletedAt: null,
    });

    await expect(
      seedEligibilityQaCanonicalIdentity(createMockPrisma(store), enabledEnv),
    ).rejects.toThrow(/already exists under tenant/);
    expect(store.createCounts.appUser).toBe(0);
  });

  it('reuses an existing matching app_user', async () => {
    const store = emptyStore();
    store.tenants.set(ELIGIBILITY_QA_CANONICAL_TENANT_ID, {
      id: ELIGIBILITY_QA_CANONICAL_TENANT_ID,
      slug: ELIGIBILITY_QA_CANONICAL_TENANT_SLUG,
      name: 'Eligibility QA',
      status: 'ACTIVE',
      deletedAt: null,
    });
    store.tenantsBySlug.set(
      ELIGIBILITY_QA_CANONICAL_TENANT_SLUG,
      ELIGIBILITY_QA_CANONICAL_TENANT_ID,
    );
    store.users.set('u-existing', {
      id: 'u-existing',
      tenantId: ELIGIBILITY_QA_CANONICAL_TENANT_ID,
      cognitoSub: ELIGIBILITY_QA_CANONICAL_COGNITO_SUB,
      email: ELIGIBILITY_QA_CANONICAL_USER_EMAIL,
      displayName: 'Eligibility QA Reviewer',
      status: 'ACTIVE',
      deletedAt: null,
    });

    const result = await seedEligibilityQaCanonicalIdentity(
      createMockPrisma(store),
      enabledEnv,
    );
    expect(result.userCreated).toBe(false);
    expect(result.userId).toBe('u-existing');
    expect(store.createCounts.appUser).toBe(0);
  });

  it('ensures role contains exact required eligibility scopes (no wildcard/admin)', async () => {
    const store = emptyStore();
    const result = await seedEligibilityQaCanonicalIdentity(
      createMockPrisma(store),
      enabledEnv,
    );
    expect(result.roleScopes).toEqual([...ELIGIBILITY_QA_CANONICAL_ROLE_SCOPES]);
    expect(result.roleScopes).not.toContain('*');
    expect(result.roleScopes).not.toContain('admin');
    expect(result.roleScopes).not.toContain('admin:*');
    expect(result.roleScopes).not.toContain('*:*');

    const role = [...store.roles.values()].find(
      (r) => r.key === ELIGIBILITY_QA_CANONICAL_ROLE_KEY,
    );
    expect(role?.name).toBe(ELIGIBILITY_QA_CANONICAL_ROLE_NAME);
    expect(role?.scopes).toEqual([...ELIGIBILITY_QA_CANONICAL_ROLE_SCOPES]);
  });

  it('keeps unexpected existing role scopes and reports them', async () => {
    const store = emptyStore();
    store.roles.set('r1', {
      id: 'r1',
      key: ELIGIBILITY_QA_CANONICAL_ROLE_KEY,
      name: ELIGIBILITY_QA_CANONICAL_ROLE_NAME,
      scopes: ['eligibility:read', 'custom:extra'],
    });

    const result = await seedEligibilityQaCanonicalIdentity(
      createMockPrisma(store),
      enabledEnv,
    );
    expect(result.roleCreated).toBe(false);
    expect(result.unexpectedRoleScopes).toEqual(['custom:extra']);
    expect(result.roleScopes).toEqual(
      expect.arrayContaining([...ELIGIBILITY_QA_CANONICAL_ROLE_SCOPES]),
    );
    expect(result.roleScopes).toContain('custom:extra');
    expect(result.roleScopes).not.toContain('*');
    expect(result.roleScopes).not.toContain('admin');
  });

  it('does not create a duplicate user_role', async () => {
    const store = emptyStore();
    const first = await seedEligibilityQaCanonicalIdentity(
      createMockPrisma(store),
      enabledEnv,
    );
    expect(first.userRoleCreated).toBe(true);
    expect(store.createCounts.userRole).toBe(1);

    const second = await seedEligibilityQaCanonicalIdentity(
      createMockPrisma(store),
      enabledEnv,
    );
    expect(second.userRoleCreated).toBe(false);
    expect(store.createCounts.userRole).toBe(1);
    expect(second.userRoleId).toBe(first.userRoleId);
  });

  it('second seed run is idempotent', async () => {
    const store = emptyStore();
    const prisma = createMockPrisma(store);
    const first = await seedEligibilityQaCanonicalIdentity(prisma, enabledEnv);
    const countsAfterFirst = { ...store.createCounts };
    const second = await seedEligibilityQaCanonicalIdentity(prisma, enabledEnv);

    expect(second).toMatchObject({
      tenantId: first.tenantId,
      roleId: first.roleId,
      userId: first.userId,
      userRoleId: first.userRoleId,
      tenantCreated: false,
      roleCreated: false,
      userCreated: false,
      userRoleCreated: false,
    });
    expect(store.createCounts).toEqual(countsAfterFirst);
  });

  it('does not import or use TypeORM users/tenants repositories', () => {
    // Static source contract: seeder module must stay Prisma-only.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs') as typeof import('fs');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require('path') as typeof import('path');
    const seederPath = path.join(
      __dirname,
      'eligibility-qa-canonical-identity.seeder.ts',
    );
    const source = fs.readFileSync(seederPath, 'utf8');
    expect(source).not.toMatch(/from ['"]typeorm['"]/);
    expect(source).not.toMatch(/getRepository/);
    expect(source).not.toMatch(/DataSource/);
    expect(source).not.toMatch(/entities\/user\.entity/);
    expect(source).not.toMatch(/entities\/tenant\.entity/);
    expect(source).not.toMatch(/entities\/role\.entity/);
    expect(source).not.toMatch(/entities\/permission\.entity/);
    expect(source).not.toMatch(/role_permissions/);
    expect(source).toMatch(/appUser/);
    expect(source).toMatch(/userRole/);
    expect(source).toMatch(/tx\.tenant/);
    expect(source).toMatch(/tx\.role/);
  });

  it('parseRoleScopes accepts JSON string and array forms', () => {
    expect(parseRoleScopes(['eligibility:read'])).toEqual(['eligibility:read']);
    expect(parseRoleScopes(JSON.stringify(['eligibility:run']))).toEqual([
      'eligibility:run',
    ]);
    expect(parseRoleScopes(null)).toEqual([]);
  });

  it('fails closed on soft-deleted fixed tenant without mutating', async () => {
    const store = emptyStore();
    store.tenants.set(ELIGIBILITY_QA_CANONICAL_TENANT_ID, {
      id: ELIGIBILITY_QA_CANONICAL_TENANT_ID,
      slug: ELIGIBILITY_QA_CANONICAL_TENANT_SLUG,
      name: 'Eligibility QA',
      status: 'ACTIVE',
      deletedAt: new Date('2024-01-01T00:00:00.000Z'),
    });
    store.tenantsBySlug.set(
      ELIGIBILITY_QA_CANONICAL_TENANT_SLUG,
      ELIGIBILITY_QA_CANONICAL_TENANT_ID,
    );

    await expect(
      seedEligibilityQaCanonicalIdentity(createMockPrisma(store), enabledEnv),
    ).rejects.toBeInstanceOf(EligibilityQaCanonicalSeedError);
    expect(store.createCounts.tenant).toBe(0);
  });
});
