import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { CognitoJwtVerifier } from '../../infrastructure/identity/cognito.guard';
import { AccountsService } from '../../modules/accounts/accounts.service';
import {
  buildPrincipal,
  type PrincipalAccount,
  type SoftAccount,
} from '../auth/principal.factory';
import type { AuthenticatedRequest } from '../auth/principal';
import { isCognitoConfigured } from '../auth/security.bootstrap';
import { PUBLIC_KEY } from '../decorators/authz.decorator';
import { PUBLIC_ROUTE_KEY } from '../decorators/public.decorator';
import { ROLE_SCOPES } from '../auth/scopes';
import { DEV_TENANT_UUID, isPublicApiPath, isUuid } from '../tenancy/tenant-context';

function authRequired(): boolean {
  return String(process.env.AUTH_REQUIRED ?? '').toLowerCase() === 'true';
}

function devLocalRole(): string {
  return (process.env.DEV_LOCAL_ROLE ?? 'reviewer').trim().toLowerCase();
}

function softAccount(cognitoSub: string, headerTenant?: string | null): SoftAccount {
  const tenantId =
    headerTenant && isUuid(headerTenant.trim())
      ? headerTenant.trim()
      : DEV_TENANT_UUID;
  const subject = cognitoSub || 'local:anonymous';
  const role = subject.toLowerCase().includes('admin') ? 'admin' : devLocalRole();
  const permissions: string[] =
    role === 'admin' || subject.toLowerCase().includes('admin')
      ? ['*']
      : (ROLE_SCOPES[role] ? [...ROLE_SCOPES[role]] : ['*']);
  return {
    id: `soft:${subject}`,
    email: `${subject}@local.dev`,
    firstName: 'Local',
    lastName: 'Dev',
    cognitoSub: subject,
    tenant: { id: tenantId, name: 'Local Dev', slug: 'local-dev' },
    role: { name: role },
    permissions,
  };
}

function attachIdentity(
  request: AuthenticatedRequest,
  account: PrincipalAccount,
  opts: {
    subject: string;
    authMode: 'cognito-jwt' | 'dev-local';
    tokenId?: string;
  },
): void {
  request.user = account;
  request.principal = buildPrincipal(account, opts);
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly accountsService: AccountsService,
    private readonly reflector: Reflector,
    private readonly config: ConfigService,
    private readonly cognitoVerifier: CognitoJwtVerifier,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();

    const isPublic =
      this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ||
      this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [
        context.getHandler(),
        context.getClass(),
      ]);

    if (isPublic || isPublicApiPath(request.url ?? '/')) {
      return true;
    }

    const headerSub = request.headers['x-user-sub'];
    const cognitoSubHeader = Array.isArray(headerSub) ? headerSub[0] : headerSub;
    const headerTenantRaw = request.headers['x-tenant-id'];
    const headerTenant = Array.isArray(headerTenantRaw)
      ? headerTenantRaw[0]
      : headerTenantRaw;

    const authHeader = request.headers.authorization;
    const bearer =
      typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : '';

    if (bearer && isCognitoConfigured(this.config)) {
      const payload = await this.cognitoVerifier.verify(bearer);
      const sub = String(payload.sub ?? '').trim();
      if (!sub) {
        throw new UnauthorizedException('Invalid Cognito token subject');
      }
      const user = await this.accountsService.findByCognitoSub(sub);
      if (!user) {
        throw new UnauthorizedException('User not found');
      }
      const tokenTenant = payload['tenant_id'] ?? payload['custom:tenant_id'];
      if (
        tokenTenant &&
        isUuid(String(tokenTenant)) &&
        user.tenant.id !== String(tokenTenant).trim()
      ) {
        throw new UnauthorizedException('User not found');
      }
      attachIdentity(request, user, {
        subject: sub,
        authMode: 'cognito-jwt',
        tokenId: typeof payload.jti === 'string' ? payload.jti : undefined,
      });
      return true;
    }

    if (isCognitoConfigured(this.config) && authRequired()) {
      throw new UnauthorizedException('Bearer token required');
    }

    const sub = cognitoSubHeader ? String(cognitoSubHeader).trim() : '';

    if (!sub) {
      if (authRequired()) {
        throw new UnauthorizedException('Missing user identity');
      }
      const account = softAccount('', headerTenant ?? null);
      attachIdentity(request, account, {
        subject: account.cognitoSub,
        authMode: 'dev-local',
      });
      return true;
    }

    const user = await this.accountsService.findByCognitoSub(sub);
    if (!user) {
      if (authRequired()) {
        throw new UnauthorizedException('User not found');
      }
      const account = softAccount(sub, headerTenant ?? null);
      attachIdentity(request, account, {
        subject: sub,
        authMode: 'dev-local',
      });
      return true;
    }

    if (
      headerTenant &&
      isUuid(headerTenant) &&
      user.tenant.id !== headerTenant.trim()
    ) {
      throw new UnauthorizedException('User not found');
    }

    attachIdentity(request, user, {
      subject: sub,
      authMode: isCognitoConfigured(this.config) ? 'cognito-jwt' : 'dev-local',
    });
    return true;
  }
}
