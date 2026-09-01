import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { ScopeGuard } from './scope.guard';
import { Scope } from '../auth/scopes';
import { SCOPES_KEY } from '../decorators/authz.decorator';
import { isPublicApiPath } from '../tenancy/tenant-context';
import { buildPrincipal, type SoftAccount } from '../auth/principal.factory';

describe('ScopeGuard', () => {
  const reviewerAccount: SoftAccount = {
    id: 'soft:reviewer',
    email: 'reviewer@local.dev',
    firstName: 'Local',
    lastName: 'Dev',
    cognitoSub: 'local:reviewer',
    tenant: { id: '00000000-0000-4000-8000-000000000001', name: 'Dev', slug: 'dev' },
    role: { name: 'reviewer' },
    permissions: [],
  };

  const clinicianAccount: SoftAccount = {
    ...reviewerAccount,
    id: 'soft:clinician',
    cognitoSub: 'local:clinician',
    role: { name: 'clinician' },
  };

  function contextFor(
    request: Record<string, unknown>,
    scopes?: Scope[],
  ): ExecutionContext {
    const reflector = {
      getAllAndOverride: jest.fn((key: string) => {
        if (key === SCOPES_KEY) return scopes;
        return false;
      }),
    };
    const guard = new ScopeGuard(reflector as never);
    const ctx = {
      switchToHttp: () => ({ getRequest: () => request }),
      getHandler: () => 'handler',
      getClass: () => 'class',
    } as unknown as ExecutionContext;
    return ctx;
  }

  it('allows public API paths without principal', () => {
    const guard = new ScopeGuard({ getAllAndOverride: () => false } as never);
    const ctx = {
      switchToHttp: () => ({ getRequest: () => ({ url: '/api/v1/health/ready' }) }),
      getHandler: () => 'handler',
      getClass: () => 'class',
    } as unknown as ExecutionContext;
    expect(guard.canActivate(ctx)).toBe(true);
    expect(isPublicApiPath('/api/v1/health/ready')).toBe(true);
  });

  it('requires principal when scopes are declared', () => {
    const guard = new ScopeGuard({
      getAllAndOverride: (key: string) => (key === SCOPES_KEY ? [Scope.PREAUTH_READ] : false),
    } as never);
    const ctx = contextFor({ url: '/api/v1/preauth/orders/x' }, [Scope.PREAUTH_READ]);
    expect(() => guard.canActivate(ctx)).toThrow('No verified principal');
  });

  it('allows reviewer to read preauth', () => {
    const request = {
      url: '/api/v1/preauth/orders/x',
      principal: buildPrincipal(reviewerAccount, {
        subject: reviewerAccount.cognitoSub,
        authMode: 'dev-local',
      }),
    };
    const guard = new ScopeGuard({
      getAllAndOverride: (key: string) => (key === SCOPES_KEY ? [Scope.PREAUTH_READ] : false),
    } as never);
    const ctx = contextFor(request, [Scope.PREAUTH_READ]);
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it('blocks clinician from submit scope', () => {
    const request = {
      url: '/api/v1/preauth/orders/x/submit',
      principal: buildPrincipal(clinicianAccount, {
        subject: clinicianAccount.cognitoSub,
        authMode: 'dev-local',
      }),
    };
    const guard = new ScopeGuard({
      getAllAndOverride: (key: string) =>
        key === SCOPES_KEY ? [Scope.PREAUTH_SUBMIT] : false,
    } as never);
    const ctx = contextFor(request, [Scope.PREAUTH_SUBMIT]);
    expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
  });
});
