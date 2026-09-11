import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthenticatedRequest } from '../auth/principal';
import { hasScope } from '../auth/principal';
import type { PrincipalAccount } from '../auth/principal.factory';
import { Scope, isKnownScope } from '../auth/scopes';
import { PUBLIC_KEY } from '../decorators/authz.decorator';
import { PERMISSIONS_KEY } from '../decorators/permissions.decorator';
import { PUBLIC_ROUTE_KEY } from '../decorators/public.decorator';
import { isPublicApiPath } from '../tenancy/tenant-context';

@Injectable()
export class PermissionGuard implements CanActivate {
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

    const request = context
      .switchToHttp()
      .getRequest<AuthenticatedRequest>();

    if (isPublic || isPublicApiPath(request.url ?? '/')) {
      return true;
    }

    const requiredPermissions = this.reflector.getAllAndOverride<string[]>(
      PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!requiredPermissions || requiredPermissions.length === 0) {
      return true;
    }

    const user = request.user as PrincipalAccount | undefined;
    if (!user) {
      throw new ForbiddenException('User context missing');
    }

    const roleName = (user.role?.name ?? '').toLowerCase();

    if (
      roleName === 'admin' ||
      roleName === 'administrator' ||
      user.permissions?.includes('*')
    ) {
      return true;
    }

    const userPerms: string[] = Array.isArray(user.permissions)
      ? user.permissions
      : [];
    const principal = request.principal;

    const hasAll = requiredPermissions.every((perm) => {
      if (userPerms.includes(perm) || userPerms.includes('*')) return true;
      if (principal && isKnownScope(perm) && hasScope(principal, perm as Scope))
        return true;
      return false;
    });

    if (!hasAll) {
      throw new ForbiddenException('Insufficient permissions');
    }

    return true;
  }
}
