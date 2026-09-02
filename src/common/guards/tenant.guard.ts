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
import { isPublicApiPath } from '../tenancy/tenant-context';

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

    if (!user && !principal) {
      throw new ForbiddenException('User context missing');
    }

    if (principal && user?.tenant && user.tenant.id !== principal.tenantId) {
      throw new ForbiddenException('Tenant context mismatch');
    }

    const tenantId = principal?.tenantId ?? user?.tenant?.id;
    if (!tenantId) {
      throw new ForbiddenException('Tenant context missing');
    }

    request.tenant =
      user?.tenant ??
      ({
        id: tenantId,
        name: 'Unknown',
        slug: 'unknown',
      } as { id: string; name: string; slug: string });

    return true;
  }
}
