import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AccountsService } from '../../modules/accounts/accounts.service';
import { PUBLIC_ROUTE_KEY } from '../decorators/public.decorator';
import { DEV_TENANT_UUID, isPublicApiPath, isUuid } from '../tenancy/tenant-context';

function authRequired(): boolean {
  return String(process.env.AUTH_REQUIRED ?? '').toLowerCase() === 'true';
}

function softAccount(cognitoSub: string, headerTenant?: string | null) {
  const tenantId =
    headerTenant && isUuid(headerTenant.trim())
      ? headerTenant.trim()
      : DEV_TENANT_UUID;
  return {
    id: `soft:${cognitoSub || 'anonymous'}`,
    email: `${cognitoSub || 'anonymous'}@local.dev`,
    firstName: 'Local',
    lastName: 'Dev',
    cognitoSub: cognitoSub || 'local:anonymous',
    tenant: { id: tenantId, name: 'Local Dev', slug: 'local-dev' },
    role: { name: 'REVIEWER' },
    permissions: ['*'],
  };
}

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly accountsService: AccountsService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{
      url?: string;
      headers: Record<string, string | string[] | undefined>;
      user?: unknown;
    }>();

    const isPublic = this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic || isPublicApiPath(request.url ?? '/')) {
      return true;
    }

    const headerSub = request.headers['x-user-sub'];
    const cognitoSub = Array.isArray(headerSub) ? headerSub[0] : headerSub;
    const headerTenantRaw = request.headers['x-tenant-id'];
    const headerTenant = Array.isArray(headerTenantRaw)
      ? headerTenantRaw[0]
      : headerTenantRaw;
    const sub = cognitoSub ? String(cognitoSub).trim() : '';

    if (!sub) {
      if (authRequired()) {
        throw new UnauthorizedException('Missing user identity');
      }
      request.user = softAccount('', headerTenant ?? null);
      return true;
    }

    const user = await this.accountsService.findByCognitoSub(sub);
    if (!user) {
      if (authRequired()) {
        throw new UnauthorizedException('User not found');
      }
      request.user = softAccount(sub, headerTenant ?? null);
      return true;
    }

    if (
      headerTenant &&
      isUuid(headerTenant) &&
      user.tenant.id !== headerTenant.trim()
    ) {
      throw new UnauthorizedException('User not found');
    }

    request.user = user;
    return true;
  }
}
