import {
  ALLOW_ELIGIBILITY_QA_SEED_ENV,
  ELIGIBILITY_QA_CANONICAL_COGNITO_SUB,
  ELIGIBILITY_QA_CANONICAL_ROLE_KEY,
  ELIGIBILITY_QA_CANONICAL_ROLE_NAME,
  ELIGIBILITY_QA_CANONICAL_ROLE_SCOPES,
  ELIGIBILITY_QA_CANONICAL_TENANT_ID,
  ELIGIBILITY_QA_CANONICAL_TENANT_NAME,
  ELIGIBILITY_QA_CANONICAL_TENANT_SLUG,
  ELIGIBILITY_QA_CANONICAL_TENANT_STATUS,
  ELIGIBILITY_QA_CANONICAL_USER_DISPLAY_NAME,
  ELIGIBILITY_QA_CANONICAL_USER_EMAIL,
  ELIGIBILITY_QA_CANONICAL_USER_STATUS,
  ELIGIBILITY_QA_MODE_ENV,
} from './eligibility-qa-canonical-identity.constants';

export class EligibilityQaCanonicalSeedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EligibilityQaCanonicalSeedError';
  }
}

export class EligibilityQaCanonicalSeedDisabledError extends EligibilityQaCanonicalSeedError {
  constructor(message: string) {
    super(message);
    this.name = 'EligibilityQaCanonicalSeedDisabledError';
  }
}

export type EligibilityQaCanonicalSeedResult = {
  tenantId: string;
  tenantCreated: boolean;
  roleId: string;
  roleCreated: boolean;
  roleScopes: string[];
  unexpectedRoleScopes: string[];
  userId: string;
  userCreated: boolean;
  userRoleId: string;
  userRoleCreated: boolean;
};

type TenantRow = {
  id: string;
  slug: string;
  name: string;
  status: string;
  deletedAt: Date | null;
};

type RoleRow = {
  id: string;
  key: string;
  name: string;
  scopes: unknown;
};

type AppUserRow = {
  id: string;
  tenantId: string;
  cognitoSub: string;
  email: string;
  displayName: string;
  status: string;
  deletedAt: Date | null;
};

type UserRoleRow = {
  id: string;
  tenantId: string;
  userId: string;
  roleId: string;
};

/** Minimal Prisma surface used by the canonical identity seeder (no TypeORM). */
export type EligibilityQaCanonicalPrismaTx = {
  tenant: {
    findUnique: (args: {
      where: { id?: string; slug?: string };
    }) => Promise<TenantRow | null>;
    create: (args: {
      data: {
        id: string;
        name: string;
        slug: string;
        status: string;
      };
    }) => Promise<TenantRow>;
  };
  role: {
    findUnique: (args: { where: { key: string } }) => Promise<RoleRow | null>;
    create: (args: {
      data: {
        key: string;
        name: string;
        scopes: string[];
        description?: string;
      };
    }) => Promise<RoleRow>;
    update: (args: {
      where: { id: string };
      data: { name?: string; scopes?: string[] };
    }) => Promise<RoleRow>;
  };
  appUser: {
    findUnique: (args: {
      where: { cognitoSub: string };
    }) => Promise<AppUserRow | null>;
    create: (args: {
      data: {
        tenantId: string;
        cognitoSub: string;
        email: string;
        displayName: string;
        status: string;
      };
    }) => Promise<AppUserRow>;
    update: (args: {
      where: { id: string };
      data: {
        email?: string;
        displayName?: string;
        status?: string;
        deletedAt?: Date | null;
      };
    }) => Promise<AppUserRow>;
  };
  userRole: {
    findUnique: (args: {
      where: {
        uniq_user_role: {
          tenantId: string;
          userId: string;
          roleId: string;
        };
      };
    }) => Promise<UserRoleRow | null>;
    create: (args: {
      data: {
        tenantId: string;
        userId: string;
        roleId: string;
      };
    }) => Promise<UserRoleRow>;
  };
};

export type EligibilityQaCanonicalPrisma = {
  $transaction: <T>(
    fn: (tx: EligibilityQaCanonicalPrismaTx) => Promise<T>,
    options?: unknown,
  ) => Promise<T>;
};

export function isEligibilityQaCanonicalSeedAllowed(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  return (
    env[ELIGIBILITY_QA_MODE_ENV] === 'true' &&
    env[ALLOW_ELIGIBILITY_QA_SEED_ENV] === 'true'
  );
}

export function assertEligibilityQaCanonicalSeedAllowed(
  env: NodeJS.ProcessEnv = process.env,
): void {
  const qaMode = env[ELIGIBILITY_QA_MODE_ENV] === 'true';
  const allowSeed = env[ALLOW_ELIGIBILITY_QA_SEED_ENV] === 'true';
  if (!qaMode || !allowSeed) {
    const missing: string[] = [];
    if (!qaMode) missing.push(`${ELIGIBILITY_QA_MODE_ENV}=true`);
    if (!allowSeed) missing.push(`${ALLOW_ELIGIBILITY_QA_SEED_ENV}=true`);
    throw new EligibilityQaCanonicalSeedDisabledError(
      `Eligibility QA canonical seed is disabled. Set ${missing.join(' and ')} to run explicitly. No database writes were performed.`,
    );
  }
}

export function parseRoleScopes(scopes: unknown): string[] {
  let value = scopes;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return [];
    }
  }
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function mergeRequiredScopes(existing: string[]): {
  scopes: string[];
  unexpected: string[];
  missingAdded: string[];
} {
  const required = [...ELIGIBILITY_QA_CANONICAL_ROLE_SCOPES];
  const requiredSet = new Set<string>(required);
  const unexpected = existing.filter((s) => !requiredSet.has(s));
  const existingSet = new Set(existing);
  const missingAdded = required.filter((s) => !existingSet.has(s));
  // Keep unrelated scopes; ensure required scopes are present; no wildcards added.
  const scopes = [...existing.filter((s) => !requiredSet.has(s)), ...required];
  return { scopes, unexpected, missingAdded };
}

async function ensureTenant(
  tx: EligibilityQaCanonicalPrismaTx,
): Promise<{ tenant: TenantRow; created: boolean }> {
  const byId = await tx.tenant.findUnique({
    where: { id: ELIGIBILITY_QA_CANONICAL_TENANT_ID },
  });

  if (byId) {
    if (byId.slug !== ELIGIBILITY_QA_CANONICAL_TENANT_SLUG) {
      throw new EligibilityQaCanonicalSeedError(
        `Tenant conflict: id ${ELIGIBILITY_QA_CANONICAL_TENANT_ID} exists with incompatible slug "${byId.slug}" (expected "${ELIGIBILITY_QA_CANONICAL_TENANT_SLUG}"). Refusing to mutate.`,
      );
    }
    if (byId.status !== ELIGIBILITY_QA_CANONICAL_TENANT_STATUS) {
      throw new EligibilityQaCanonicalSeedError(
        `Tenant conflict: id ${ELIGIBILITY_QA_CANONICAL_TENANT_ID} exists with incompatible status "${byId.status}" (expected "${ELIGIBILITY_QA_CANONICAL_TENANT_STATUS}"). Refusing to mutate.`,
      );
    }
    if (byId.deletedAt != null) {
      throw new EligibilityQaCanonicalSeedError(
        `Tenant conflict: id ${ELIGIBILITY_QA_CANONICAL_TENANT_ID} is soft-deleted. Refusing to mutate.`,
      );
    }
    return { tenant: byId, created: false };
  }

  const bySlug = await tx.tenant.findUnique({
    where: { slug: ELIGIBILITY_QA_CANONICAL_TENANT_SLUG },
  });
  if (bySlug && bySlug.id !== ELIGIBILITY_QA_CANONICAL_TENANT_ID) {
    throw new EligibilityQaCanonicalSeedError(
      `Tenant conflict: slug "${ELIGIBILITY_QA_CANONICAL_TENANT_SLUG}" already exists under different id ${bySlug.id} (required ${ELIGIBILITY_QA_CANONICAL_TENANT_ID}). Refusing to rewrite tenant id.`,
    );
  }

  const tenant = await tx.tenant.create({
    data: {
      id: ELIGIBILITY_QA_CANONICAL_TENANT_ID,
      name: ELIGIBILITY_QA_CANONICAL_TENANT_NAME,
      slug: ELIGIBILITY_QA_CANONICAL_TENANT_SLUG,
      status: ELIGIBILITY_QA_CANONICAL_TENANT_STATUS,
    },
  });
  return { tenant, created: true };
}

async function ensureRole(
  tx: EligibilityQaCanonicalPrismaTx,
): Promise<{
  role: RoleRow;
  created: boolean;
  scopes: string[];
  unexpected: string[];
}> {
  const existing = await tx.role.findUnique({
    where: { key: ELIGIBILITY_QA_CANONICAL_ROLE_KEY },
  });

  if (!existing) {
    const scopes = [...ELIGIBILITY_QA_CANONICAL_ROLE_SCOPES];
    const role = await tx.role.create({
      data: {
        key: ELIGIBILITY_QA_CANONICAL_ROLE_KEY,
        name: ELIGIBILITY_QA_CANONICAL_ROLE_NAME,
        scopes,
        description: 'Synthetic Eligibility QA reviewer (canonical Prisma seed)',
      },
    });
    return { role, created: true, scopes, unexpected: [] };
  }

  const parsed = parseRoleScopes(existing.scopes);
  const { scopes, unexpected, missingAdded } = mergeRequiredScopes(parsed);
  let role = existing;
  const nameNeedsUpdate = existing.name !== ELIGIBILITY_QA_CANONICAL_ROLE_NAME;
  if (missingAdded.length > 0 || nameNeedsUpdate) {
    role = await tx.role.update({
      where: { id: existing.id },
      data: {
        ...(nameNeedsUpdate
          ? { name: ELIGIBILITY_QA_CANONICAL_ROLE_NAME }
          : {}),
        ...(missingAdded.length > 0 ? { scopes } : {}),
      },
    });
  }

  return {
    role,
    created: false,
    scopes: parseRoleScopes(role.scopes).length
      ? parseRoleScopes(role.scopes)
      : scopes,
    unexpected,
  };
}

async function ensureAppUser(
  tx: EligibilityQaCanonicalPrismaTx,
  tenantId: string,
): Promise<{ user: AppUserRow; created: boolean }> {
  const existing = await tx.appUser.findUnique({
    where: { cognitoSub: ELIGIBILITY_QA_CANONICAL_COGNITO_SUB },
  });

  if (existing) {
    if (existing.tenantId !== tenantId) {
      throw new EligibilityQaCanonicalSeedError(
        `App user conflict: cognito_sub "${ELIGIBILITY_QA_CANONICAL_COGNITO_SUB}" already exists under tenant ${existing.tenantId} (required ${tenantId}). Refusing to move or duplicate.`,
      );
    }
    const needsUpdate =
      existing.email !== ELIGIBILITY_QA_CANONICAL_USER_EMAIL ||
      existing.displayName !== ELIGIBILITY_QA_CANONICAL_USER_DISPLAY_NAME ||
      existing.status !== ELIGIBILITY_QA_CANONICAL_USER_STATUS ||
      existing.deletedAt != null;
    if (needsUpdate) {
      const user = await tx.appUser.update({
        where: { id: existing.id },
        data: {
          email: ELIGIBILITY_QA_CANONICAL_USER_EMAIL,
          displayName: ELIGIBILITY_QA_CANONICAL_USER_DISPLAY_NAME,
          status: ELIGIBILITY_QA_CANONICAL_USER_STATUS,
          deletedAt: null,
        },
      });
      return { user, created: false };
    }
    return { user: existing, created: false };
  }

  const user = await tx.appUser.create({
    data: {
      tenantId,
      cognitoSub: ELIGIBILITY_QA_CANONICAL_COGNITO_SUB,
      email: ELIGIBILITY_QA_CANONICAL_USER_EMAIL,
      displayName: ELIGIBILITY_QA_CANONICAL_USER_DISPLAY_NAME,
      status: ELIGIBILITY_QA_CANONICAL_USER_STATUS,
    },
  });
  return { user, created: true };
}

async function ensureUserRole(
  tx: EligibilityQaCanonicalPrismaTx,
  tenantId: string,
  userId: string,
  roleId: string,
): Promise<{ userRole: UserRoleRow; created: boolean }> {
  const existing = await tx.userRole.findUnique({
    where: {
      uniq_user_role: { tenantId, userId, roleId },
    },
  });
  if (existing) {
    return { userRole: existing, created: false };
  }
  const userRole = await tx.userRole.create({
    data: { tenantId, userId, roleId },
  });
  return { userRole, created: true };
}

/**
 * Idempotent canonical Eligibility QA identity seed.
 * Touches only Prisma models: tenant, role, app_user, user_role.
 * Must not use TypeORM repositories or legacy identity tables.
 */
export async function seedEligibilityQaCanonicalIdentity(
  prisma: EligibilityQaCanonicalPrisma,
  env: NodeJS.ProcessEnv = process.env,
): Promise<EligibilityQaCanonicalSeedResult> {
  assertEligibilityQaCanonicalSeedAllowed(env);

  return prisma.$transaction(async (tx) => {
    const { tenant, created: tenantCreated } = await ensureTenant(tx);
    const {
      role,
      created: roleCreated,
      scopes: roleScopes,
      unexpected: unexpectedRoleScopes,
    } = await ensureRole(tx);
    const { user, created: userCreated } = await ensureAppUser(tx, tenant.id);
    const { userRole, created: userRoleCreated } = await ensureUserRole(
      tx,
      tenant.id,
      user.id,
      role.id,
    );

    return {
      tenantId: tenant.id,
      tenantCreated,
      roleId: role.id,
      roleCreated,
      roleScopes,
      unexpectedRoleScopes,
      userId: user.id,
      userCreated,
      userRoleId: userRole.id,
      userRoleCreated,
    };
  });
}
