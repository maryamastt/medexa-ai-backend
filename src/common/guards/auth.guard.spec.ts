import { ExecutionContext } from '@nestjs/common';
import { AuthGuard } from './auth.guard';
import { TenantGuard } from './tenant.guard';

describe('AuthGuard', () => {
  const request: { headers: Record<string, string>; user?: unknown } = {
    headers: {},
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
    get: jest.fn(),
  };
  const verifier = {
    verify: jest.fn(),
  };
  const guard = new AuthGuard(
    accounts as any,
    reflector as any,
    config as any,
    verifier as any,
  );

  beforeEach(() => {
    request.headers = {};
    delete request.user;
    accounts.findByCognitoSub.mockReset();
    reflector.getAllAndOverride.mockReset();
    config.get.mockReset();
    verifier.verify.mockReset();
  });

  it('allows a route marked public without identity', async () => {
    reflector.getAllAndOverride.mockReturnValue(true);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(accounts.findByCognitoSub).not.toHaveBeenCalled();
  });

  it('rejects x-user-sub when Cognito is configured', async () => {
    reflector.getAllAndOverride.mockReturnValue(false);
    config.get.mockImplementation((key: string) =>
      key === 'cognito.issuer'
        ? 'https://cognito-idp.us-east-1.amazonaws.com/pool'
        : undefined,
    );
    request.headers = { 'x-user-sub': 'spoofed' };

    await expect(guard.canActivate(context)).rejects.toThrow(
      'Missing Bearer token',
    );
  });

  it('loads the account from a verified Cognito subject', async () => {
    reflector.getAllAndOverride.mockReturnValue(false);
    config.get.mockImplementation((key: string) =>
      key === 'cognito.issuer'
        ? 'https://cognito-idp.us-east-1.amazonaws.com/pool'
        : undefined,
    );
    request.headers = { authorization: 'Bearer token' };
    verifier.verify.mockResolvedValue({
      sub: 'user-sub',
      tenant_id: 'tenant-id',
    });
    accounts.findByCognitoSub.mockResolvedValue({
      id: 'user-id',
      tenant: { id: 'tenant-id' },
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(verifier.verify).toHaveBeenCalledWith('token');
    expect(accounts.findByCognitoSub).toHaveBeenCalledWith('user-sub');
    expect((request.user as { id: string }).id).toBe('user-id');
  });

  it('rejects a verified token for a different tenant', async () => {
    reflector.getAllAndOverride.mockReturnValue(false);
    config.get.mockImplementation((key: string) =>
      key === 'cognito.issuer'
        ? 'https://cognito-idp.us-east-1.amazonaws.com/pool'
        : undefined,
    );
    request.headers = { authorization: 'Bearer token' };
    verifier.verify.mockResolvedValue({
      sub: 'user-sub',
      tenant_id: 'token-tenant',
    });
    accounts.findByCognitoSub.mockResolvedValue({
      id: 'user-id',
      tenant: { id: 'database-tenant' },
    });

    await expect(guard.canActivate(context)).rejects.toThrow(
      'Token tenant does not match account tenant',
    );
    expect(request.user).toBeUndefined();
  });

  it('uses x-user-sub only in local development without Cognito', async () => {
    reflector.getAllAndOverride.mockReturnValue(false);
    config.get.mockImplementation((key: string) =>
      key === 'nodeEnv' ? 'development' : undefined,
    );
    request.headers = { 'x-user-sub': 'local-user' };
    accounts.findByCognitoSub.mockResolvedValue({
      id: 'user-id',
      tenant: { id: 'tenant-id' },
    });

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(accounts.findByCognitoSub).toHaveBeenCalledWith('local-user');
  });

  it('fails closed outside development when Cognito is not configured', async () => {
    reflector.getAllAndOverride.mockReturnValue(false);
    config.get.mockImplementation((key: string) =>
      key === 'nodeEnv' ? 'production' : undefined,
    );
    request.headers = { 'x-user-sub': 'spoofed' };

    await expect(guard.canActivate(context)).rejects.toThrow(
      'Cognito authentication is not configured',
    );
    expect(accounts.findByCognitoSub).not.toHaveBeenCalled();
  });
});

describe('TenantGuard', () => {
  it('allows a route marked public without tenant context', () => {
    const reflector = {
      getAllAndOverride: jest.fn().mockReturnValue(true),
    };
    const guard = new TenantGuard(reflector as any);
    const context = {
      switchToHttp: () => ({ getRequest: () => ({}) }),
      getHandler: () => 'handler',
      getClass: () => 'class',
    } as unknown as ExecutionContext;

    expect(guard.canActivate(context)).toBe(true);
  });
});
