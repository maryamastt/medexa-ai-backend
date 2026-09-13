import { AccountsService } from './accounts.service';

describe('AccountsService.findByCognitoSub (canonical app_user)', () => {
  function buildService(opts: {
    prismaEnabled?: boolean;
    appUser?: Record<string, unknown> | null;
    prismaError?: unknown;
    typeormUser?: Record<string, unknown> | null;
    typeormError?: unknown;
  }) {
    const findUnique = jest.fn();
    const findFirst = jest.fn();
    if (opts.prismaError) {
      findUnique.mockRejectedValue(opts.prismaError);
      findFirst.mockRejectedValue(opts.prismaError);
    } else {
      findUnique.mockResolvedValue(opts.appUser ?? null);
      findFirst.mockResolvedValue(opts.appUser ?? null);
    }

    const findOne = jest.fn();
    if (opts.typeormError) {
      findOne.mockRejectedValue(opts.typeormError);
    } else {
      findOne.mockResolvedValue(opts.typeormUser ?? null);
    }

    const prisma = {
      enabled: opts.prismaEnabled ?? true,
      raw: {
        appUser: { findUnique, findFirst },
      },
    };

    const userRepository = { findOne };
    const service = new AccountsService(
      userRepository as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      prisma as never,
    );

    return { service, findUnique, findOne };
  }

  it('loads identity from app_user / tenant / user_role.scopes (not users)', async () => {
    const { service, findUnique, findOne } = buildService({
      appUser: {
        id: 'user-1',
        email: 'qa@medexa.local',
        displayName: 'Eligibility Reviewer',
        status: 'ACTIVE',
        deletedAt: null,
        tenant: {
          id: '0ba0e864-a355-4ee1-8542-1c7f2f3ca492',
          name: 'Eligibility QA',
          slug: 'eligibility-qa',
          deletedAt: null,
        },
        userRoles: [
          {
            role: {
              id: 'role-1',
              name: 'ELIGIBILITY_QA_ADMIN',
              scopes: ['eligibility:read', 'eligibility:run', 'eligibility:bypass'],
            },
          },
        ],
      },
    });

    const account = await service.findByCognitoSub('eligibility-qa-reviewer');

    expect(findUnique).toHaveBeenCalledWith({
      where: { cognitoSub: 'eligibility-qa-reviewer' },
      include: {
        tenant: true,
        userRoles: { include: { role: true } },
      },
    });
    expect(findOne).not.toHaveBeenCalled();
    expect(account).toEqual({
      id: 'user-1',
      email: 'qa@medexa.local',
      firstName: 'Eligibility',
      lastName: 'Reviewer',
      tenant: {
        id: '0ba0e864-a355-4ee1-8542-1c7f2f3ca492',
        name: 'Eligibility QA',
        slug: 'eligibility-qa',
      },
      role: { id: 'role-1', name: 'ELIGIBILITY_QA_ADMIN' },
      permissions: [
        'eligibility:read',
        'eligibility:run',
        'eligibility:bypass',
      ],
    });
  });

  it('rejects inactive canonical users', async () => {
    const { service, findOne } = buildService({
      appUser: {
        id: 'user-1',
        email: 'qa@medexa.local',
        displayName: 'Eligibility Reviewer',
        status: 'DISABLED',
        deletedAt: null,
        tenant: {
          id: 'tenant-1',
          name: 'T',
          slug: 't',
          deletedAt: null,
        },
        userRoles: [],
      },
    });

    await expect(service.findByCognitoSub('disabled-user')).resolves.toBeNull();
    expect(findOne).not.toHaveBeenCalled();
  });

  it('rejects missing canonical users without querying when prisma miss then typeorm miss', async () => {
    const { service, findUnique, findOne } = buildService({
      appUser: null,
      typeormUser: null,
    });

    await expect(service.findByCognitoSub('missing')).resolves.toBeNull();
    expect(findUnique).toHaveBeenCalled();
    expect(findOne).toHaveBeenCalled();
  });

  it('falls back to TypeORM when Prisma app_user table is absent (P2021)', async () => {
    const { service, findOne } = buildService({
      prismaError: Object.assign(
        new Error(
          'Invalid `appUser.findUnique()` invocation: The table `public.app_user` does not exist in the current database.',
        ),
        { code: 'P2021' },
      ),
      typeormUser: null,
    });

    await expect(service.findByCognitoSub('local-user')).resolves.toBeNull();
    expect(findOne).toHaveBeenCalled();
  });

  it('does not throw when TypeORM users table is absent (AWS)', async () => {
    const { service, findOne } = buildService({
      appUser: null,
      typeormError: Object.assign(new Error('relation "users" does not exist'), {
        code: '42P01',
      }),
    });

    await expect(
      service.findByCognitoSub('eligibility-qa-reviewer'),
    ).resolves.toBeNull();
    expect(findOne).toHaveBeenCalled();
  });

  it('falls back to TypeORM users only when canonical miss and legacy table exists', async () => {
    const { service, findUnique, findOne } = buildService({
      appUser: null,
      typeormUser: {
        id: 'legacy-user',
        email: 'local@medexa.local',
        firstName: 'Local',
        lastName: 'QA',
        isActive: true,
        tenant: { id: 'tenant-local', name: 'Local', slug: 'local' },
        role: {
          id: 'role-local',
          name: 'ADMIN',
          permissions: [
            { permission: { name: 'eligibility:read' } },
            { permission: { name: 'eligibility:run' } },
          ],
        },
      },
    });

    const account = await service.findByCognitoSub('local-user');
    expect(findUnique).toHaveBeenCalled();
    expect(findOne).toHaveBeenCalled();
    expect(account?.id).toBe('legacy-user');
    expect(account?.permissions).toEqual([
      'eligibility:read',
      'eligibility:run',
    ]);
  });

  it('skips prisma when disabled (Jest) and uses TypeORM path', async () => {
    const { service, findUnique, findOne } = buildService({
      prismaEnabled: false,
      typeormUser: {
        id: 'jest-user',
        email: 'jest@medexa.local',
        firstName: 'Jest',
        lastName: 'User',
        isActive: true,
        tenant: { id: 't1', name: 'T', slug: 't' },
        role: { id: 'r1', name: 'ADMIN', permissions: [] },
      },
    });

    const account = await service.findByCognitoSub('jest-user');
    expect(findUnique).not.toHaveBeenCalled();
    expect(findOne).toHaveBeenCalled();
    expect(account?.id).toBe('jest-user');
  });

  describe('findByEmail', () => {
    it('resolves user by email from canonical app_user', async () => {
      const { service } = buildService({
        appUser: {
          id: 'user-123',
          email: 'test@clinic.ae',
          displayName: 'Test User',
          status: 'ACTIVE',
          deletedAt: null,
          tenant: {
            id: '00000000-0000-4000-8000-000000000001',
            name: 'Clinic',
            slug: 'clinic',
            deletedAt: null,
          },
          userRoles: [
            {
              role: {
                id: 'role-r',
                name: 'Reviewer',
                scopes: ['claim:write', 'claim:submit'],
              },
            },
          ],
        },
      });

      const account = await service.findByEmail('test@clinic.ae');
      expect(account).toEqual({
        id: 'user-123',
        email: 'test@clinic.ae',
        firstName: 'Test',
        lastName: 'User',
        tenant: {
          id: '00000000-0000-4000-8000-000000000001',
          name: 'Clinic',
          slug: 'clinic',
        },
        role: { id: 'role-r', name: 'Reviewer' },
        permissions: ['claim:write', 'claim:submit'],
      });
    });

    it('auto-provisions demo@medexa.com when PRODUCTION_FALLBACK_TENANT_ID is configured', async () => {
      const { service } = buildService({
        prismaEnabled: false,
        typeormUser: null,
      });

      // Demo / default-login provisioning only works when the production
      // fallback tenant is explicitly configured.
      const prevFallback = process.env.PRODUCTION_FALLBACK_TENANT_ID;
      process.env.PRODUCTION_FALLBACK_TENANT_ID = '00000000-0000-4000-8000-000000000001';
      try {
        const account = await service.findByEmail('demo@medexa.com');
        expect(account).not.toBeNull();
        expect(account?.email).toBe('demo@medexa.com');
        expect(account?.role.name).toBe('Reviewer');
        expect(account?.tenant.id).toBeDefined();
      } finally {
        if (prevFallback === undefined) delete process.env.PRODUCTION_FALLBACK_TENANT_ID;
        else process.env.PRODUCTION_FALLBACK_TENANT_ID = prevFallback;
      }
    });

    it('returns null for demo@medexa.com when PRODUCTION_FALLBACK_TENANT_ID is not configured', async () => {
      const { service } = buildService({
        prismaEnabled: false,
        typeormUser: null,
      });

      const prevFallback = process.env.PRODUCTION_FALLBACK_TENANT_ID;
      delete process.env.PRODUCTION_FALLBACK_TENANT_ID;
      try {
        const account = await service.findByEmail('demo@medexa.com');
        expect(account).toBeNull();
      } finally {
        if (prevFallback !== undefined)
          process.env.PRODUCTION_FALLBACK_TENANT_ID = prevFallback;
      }
    });

    it('returns null for unknown email', async () => {
      const { service } = buildService({
        appUser: null,
        typeormUser: null,
      });

      const account = await service.findByEmail('unknown@clinic.ae');
      expect(account).toBeNull();
    });
  });
});
