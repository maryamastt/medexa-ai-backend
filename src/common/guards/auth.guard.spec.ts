import { ExecutionContext } from '@nestjs/common';
import { AuthGuard } from './auth.guard';
import { TenantGuard } from './tenant.guard';
import { isPublicApiPath } from '../tenancy/tenant-context';
import { OpsAuthGuard } from '../../modules/ops/ops-auth.guard';
import { ConfigService } from '@nestjs/config';
import { buildPrincipal } from '../auth/principal.factory';

describe('AuthGuard', () => {
  const request: {
    url?: string;
    headers: Record<string, string | string[] | undefined>;
    user?: unknown;
    principal?: ReturnType<typeof buildPrincipal>;
  } = {
    headers: {},
    url: '/api/v1/visits',
  };
  const context = {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => 'handler',
    getClass: () => 'class',
  } as unknown as ExecutionContext;
  const accounts = {
    findByCognitoSub: jest.fn(),
  };
  const reflector = {
    getAllAndOverride: jest.fn(),
  };
  const config = {
    get: jest.fn((key: string) => {
      if (key === 'cognito.issuer') return undefined;
      return undefined;
    }),
  };
  const cognitoVerifier = {
    verify: jest.fn(),
  };
  const guard = new AuthGuard(
    accounts as never,
    reflector as never,
    config as never,
    cognitoVerifier as never,
  );

  beforeEach(() => {
    request.headers = {};
    request.url = '/api/v1/visits';
    delete request.user;
    accounts.findByCognitoSub.mockReset();
    reflector.getAllAndOverride.mockReset();
  });

  it('allows a route marked @Public() without identity', async () => {
    reflector.getAllAndOverride.mockReturnValue(true);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(accounts.findByCognitoSub).not.toHaveBeenCalled();
  });

  it('allows isPublicApiPath health routes without identity', async () => {
    reflector.getAllAndOverride.mockReturnValue(false);
    request.url = '/health';

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(accounts.findByCognitoSub).not.toHaveBeenCalled();
  });

  it('skips application AuthGuard for /ops (OpsAuthGuard remains authoritative)', async () => {
    reflector.getAllAndOverride.mockReturnValue(false);
    request.url = '/ops';
    expect(isPublicApiPath('/ops')).toBe(true);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(accounts.findByCognitoSub).not.toHaveBeenCalled();
  });

  it('soft-auths without x-user-sub when AUTH_REQUIRED is unset', async () => {
    const prev = process.env.AUTH_REQUIRED;
    delete process.env.AUTH_REQUIRED;
    reflector.getAllAndOverride.mockReturnValue(false);
    request.url = '/api/v1/reconciliation';
    request.headers = { 'x-tenant-id': '00000000-0000-4000-8000-000000000001' };

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(accounts.findByCognitoSub).not.toHaveBeenCalled();
    expect((request.user as { tenant: { id: string } }).tenant.id).toBe(
      '00000000-0000-4000-8000-000000000001',
    );
    expect(request.principal?.tenantId).toBe('00000000-0000-4000-8000-000000000001');
    expect(request.principal?.authMode).toBe('dev-local');
    process.env.AUTH_REQUIRED = prev;
  });

  it('rejects when x-tenant-id is missing (no fallback)', async () => {
    reflector.getAllAndOverride.mockReturnValue(false);
    request.url = '/api/v1/visits';
    request.headers = {};

    await expect(guard.canActivate(context)).rejects.toThrow('tenant context required');
  });

  it('rejects when x-tenant-id is not a valid UUID (no fallback)', async () => {
    reflector.getAllAndOverride.mockReturnValue(false);
    request.url = '/api/v1/visits';
    request.headers = { 'x-tenant-id': 'tenant-default' };

    await expect(guard.canActivate(context)).rejects.toThrow('tenant_id must be a UUID');
  });

  it('falls back to PRODUCTION_FALLBACK_TENANT_ID when x-tenant-id is missing and grants complete access', async () => {
    const fallbackId = '22222222-2222-4222-8222-222222222222';
    process.env.PRODUCTION_FALLBACK_TENANT_ID = fallbackId;
    reflector.getAllAndOverride.mockReturnValue(false);
    request.url = '/api/v1/visits';
    request.headers = {};

    try {
      await expect(guard.canActivate(context)).resolves.toBe(true);
      expect(request.principal?.tenantId).toBe(fallbackId);
      expect(request.principal?.roles).toContain('admin');
      expect(request.principal?.scopes.has('clinical:write' as never)).toBe(true);
    } finally {
      delete process.env.PRODUCTION_FALLBACK_TENANT_ID;
    }
  });

  it('loads the account from x-user-sub', async () => {
    reflector.getAllAndOverride.mockReturnValue(false);
    const tenantId = '00000000-0000-4000-8000-000000000001';
    request.headers = { 'x-user-sub': 'local-user', 'x-tenant-id': tenantId };
    accounts.findByCognitoSub.mockResolvedValue({
      id: 'user-id',
      email: 'u@test.com',
      firstName: 'U',
      lastName: 'Ser',
      tenant: { id: tenantId, name: 'T', slug: 't' },
      role: { name: 'reviewer' },
      permissions: [],
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(accounts.findByCognitoSub).toHaveBeenCalledWith('local-user');
    expect((request.user as { id: string }).id).toBe('user-id');
    expect(request.principal?.userId).toBe('user-id');
    expect(request.principal?.scopes.has('preauth:read' as never)).toBe(true);
  });

  it('rejects when x-tenant-id does not match the resolved account tenant', async () => {
    reflector.getAllAndOverride.mockReturnValue(false);
    request.headers = {
      'x-user-sub': 'eligibility-qa-reviewer',
      'x-tenant-id': '11111111-1111-4111-8111-111111111111',
    };
    accounts.findByCognitoSub.mockResolvedValue({
      id: 'user-id',
      tenant: { id: '0ba0e864-a355-4ee1-8542-1c7f2f3ca492' },
    });

    await expect(guard.canActivate(context)).rejects.toThrow('User not found');
    expect(request.user).toBeUndefined();
  });

  it('accepts Eligibility QA forced identity when tenant header matches', async () => {
    reflector.getAllAndOverride.mockReturnValue(false);
    const qaTenant = '0ba0e864-a355-4ee1-8542-1c7f2f3ca492';
    request.headers = {
      'x-user-sub': 'eligibility-qa-reviewer',
      'x-tenant-id': qaTenant,
    };
    accounts.findByCognitoSub.mockResolvedValue({
      id: 'user-id',
      tenant: { id: qaTenant },
      permissions: ['eligibility:read'],
      role: { name: 'ELIGIBILITY_QA_ADMIN' },
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(accounts.findByCognitoSub).toHaveBeenCalledWith(
      'eligibility-qa-reviewer',
    );
    expect((request.user as { tenant: { id: string } }).tenant.id).toBe(
      qaTenant,
    );
  });

  it('handles array x-user-sub headers', async () => {
    reflector.getAllAndOverride.mockReturnValue(false);
    const tenantId = '00000000-0000-4000-8000-000000000001';
    request.headers = { 'x-user-sub': ['array-user', 'other'], 'x-tenant-id': tenantId };
    accounts.findByCognitoSub.mockResolvedValue({
      id: 'user-id',
      tenant: { id: tenantId },
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(accounts.findByCognitoSub).toHaveBeenCalledWith('array-user');
  });

  it('rejects unknown users with 401 even when AUTH_REQUIRED is true', async () => {
    const prev = process.env.AUTH_REQUIRED;
    process.env.AUTH_REQUIRED = 'true';
    reflector.getAllAndOverride.mockReturnValue(false);
    const tenantId = '00000000-0000-4000-8000-000000000001';
    request.headers = { 'x-user-sub': 'missing-user', 'x-tenant-id': tenantId };
    accounts.findByCognitoSub.mockResolvedValue(null);

    await expect(guard.canActivate(context)).rejects.toThrow('User not found');
    expect(request.user).toBeUndefined();
    process.env.AUTH_REQUIRED = prev;
  });

  it('rejects unknown users with 401 even when AUTH_REQUIRED is unset', async () => {
    // x-user-sub was provided but not found in DB — always a hard 401,
    // regardless of AUTH_REQUIRED. AUTH_REQUIRED only gates the no-sub path.
    const prev = process.env.AUTH_REQUIRED;
    delete process.env.AUTH_REQUIRED;
    reflector.getAllAndOverride.mockReturnValue(false);
    const tenantId = '00000000-0000-4000-8000-000000000001';
    request.headers = { 'x-user-sub': 'missing-user', 'x-tenant-id': tenantId };
    accounts.findByCognitoSub.mockResolvedValue(null);

    await expect(guard.canActivate(context)).rejects.toThrow('User not found');
    expect(request.user).toBeUndefined();
    process.env.AUTH_REQUIRED = prev;
  });
});

describe('TenantGuard', () => {
  it('allows a route marked public without tenant context', () => {
    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue(true),
    };
    const guard = new TenantGuard(reflector as never);
    const context = {
      switchToHttp: () => ({ getRequest: () => ({}) }),
      getHandler: () => 'handler',
      getClass: () => 'class',
    } as unknown as ExecutionContext;

    expect(guard.canActivate(context)).toBe(true);
  });
});

describe('/ops independent operations protection', () => {
  function opsContext(authorization?: string) {
    return {
      switchToHttp: () => ({
        getRequest: () => ({ headers: { authorization } }),
        getResponse: () => ({ setHeader: jest.fn() }),
      }),
    } as unknown as ExecutionContext;
  }

  const config = {
    get: (key: string) =>
      (key === 'OPS_ADMIN_USERNAME' ? 'admin' : key === 'OPS_ADMIN_PASSWORD' ? 'strong-secret' : undefined),
  } as ConfigService;
  const opsGuard = new OpsAuthGuard(config);

  it('rejects unauthenticated /ops with 401 Operations credentials required', () => {
    expect(() => opsGuard.canActivate(opsContext(undefined))).toThrow(
      'Operations credentials required',
    );
  });

  it('rejects invalid Basic credentials for /ops', () => {
    const value = Buffer.from('admin:wrong').toString('base64');
    expect(() => opsGuard.canActivate(opsContext(`Basic ${value}`))).toThrow(
      'Operations credentials required',
    );
  });

  it('accepts matching Basic credentials for /ops', () => {
    const value = Buffer.from('admin:strong-secret').toString('base64');
    expect(opsGuard.canActivate(opsContext(`Basic ${value}`))).toBe(true);
  });
});
