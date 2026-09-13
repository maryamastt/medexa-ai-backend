import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  Optional,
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
import { PUBLIC_KEY } from '../decorators/authz.decorator';
import { PUBLIC_ROUTE_KEY } from '../decorators/public.decorator';
import {
  getProductionFallbackTenantId,
  isPublicApiPath,
  isUuid,
} from '../tenancy/tenant-context';

function authRequired(): boolean {
  return String(process.env.AUTH_REQUIRED ?? '').toLowerCase() === 'true';
}

function softAccount(cognitoSub: string, tenantId: string): SoftAccount {
  const subject = cognitoSub || 'local:admin';
  return {
    id: `soft:${subject}`,
    email: `${subject}@local.dev`,
    firstName: 'Local',
    lastName: 'Admin',
    cognitoSub: subject,
    tenant: { id: tenantId, name: 'Tenant', slug: 'tenant' },
    role: { name: 'admin' },
    permissions: ['*'],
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
    @Optional() private readonly config?: ConfigService,
    @Optional() private readonly cognitoVerifier?: CognitoJwtVerifier,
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

    const headerTenantRaw = request.headers['x-tenant-id'];
    const headerTenant = Array.isArray(headerTenantRaw)
      ? headerTenantRaw[0]
      : headerTenantRaw;

    if (headerTenant && !isUuid(String(headerTenant).trim())) {
      throw new ForbiddenException('tenant_id must be a UUID');
    }

    const headerSub = request.headers['x-user-sub'];
    const cognitoSubHeader = Array.isArray(headerSub) ? headerSub[0] : headerSub;
    const sub = cognitoSubHeader ? String(cognitoSubHeader).trim() : '';

    const user = sub ? await this.accountsService.findByCognitoSub(sub) : null;

    const fallbackTenant = getProductionFallbackTenantId();
    const candidateTenant =
      (headerTenant && isUuid(String(headerTenant).trim()) ? String(headerTenant).trim() : null) ||
      (user?.tenant?.id && isUuid(user.tenant.id) ? user.tenant.id : null) ||
      fallbackTenant;

    if (!candidateTenant) {
      if (!sub && authRequired()) {
        throw new UnauthorizedException('Missing user identity');
      }
      throw new ForbiddenException('tenant context required');
    }
    const tenantId = candidateTenant.trim();

    if (!sub) {
      // No identity provided: only allowed in dev when AUTH_REQUIRED is unset.
      if (authRequired()) {
        throw new UnauthorizedException('Missing user identity');
      }
      const account = softAccount('local:admin', tenantId);
      attachIdentity(request, account, {
        subject: account.cognitoSub,
        authMode: 'dev-local',
      });
      return true;
    }

    if (!user) {
      // x-user-sub was provided but does not match any row in the database.
      // Do NOT fall back to a soft-auth mock — require real credentials.
      throw new UnauthorizedException('User not found');
    }

    if (
      headerTenant &&
      isUuid(String(headerTenant).trim()) &&
      user.tenant.id !== String(headerTenant).trim()
    ) {
      throw new UnauthorizedException('User not found');
    }

    // Preserve the user's authentic database role and permissions
    const effectiveUser: PrincipalAccount = {
      ...user,
      tenant: { id: tenantId, name: user.tenant.name || 'Tenant', slug: user.tenant.slug || 'tenant' },
      permissions: user.permissions ?? [],
      role: user.role?.name ? { name: user.role.name } : { name: 'reviewer' },
    };

    attachIdentity(request, effectiveUser, {
      subject: sub,
      authMode: 'dev-local',
    });
    return true;
  }
}
