import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthenticatedRequest } from '../auth/principal';
import { PUBLIC_KEY } from '../decorators/authz.decorator';
import { PUBLIC_ROUTE_KEY } from '../decorators/public.decorator';
import {
  getProductionFallbackTenantId,
  isPublicApiPath,
  isUuid,
} from '../tenancy/tenant-context';

@Injectable()
export class TenantGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic =
      this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ||
      this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [
        context.getHandler(),
        context.getClass(),
      ]);

    if (isPublic) {
      return true;
    }

    const request = context
      .switchToHttp()
      .getRequest<AuthenticatedRequest>();

    if (isPublicApiPath(request.url ?? '/')) {
      return true;
    }

    const user = request.user as
      | { tenant?: { id: string; name?: string; slug?: string } }
      | undefined;
    const principal = request.principal;

    const fallbackTenant = getProductionFallbackTenantId();
    const tenantId = principal?.tenantId ?? user?.tenant?.id ?? fallbackTenant;
    if (!tenantId || !isUuid(tenantId)) {
      throw new ForbiddenException('tenant context required');
    }

    request.tenant =
      user?.tenant ??
      ({
        id: tenantId,
        name: 'Tenant',
        slug: 'tenant',
      } as { id: string; name: string; slug: string });

    return true;
  }
}
