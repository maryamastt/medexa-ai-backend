import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthenticatedRequest } from '../auth/principal';
import { hasScope } from '../auth/principal';
import { Scope } from '../auth/scopes';
import { PUBLIC_KEY, SCOPES_KEY } from '../decorators/authz.decorator';
import { PERMISSIONS_KEY } from '../decorators/permissions.decorator';
import { PUBLIC_ROUTE_KEY } from '../decorators/public.decorator';
import { isPublicApiPath } from '../tenancy/tenant-context';

/**
 * Enforces `@RequireScopes()` on pre-auth and other scoped routes.
 *
 * Legacy `@RequirePermission()` routes defer to PermissionGuard.
 * Routes with neither scope nor permission metadata remain open (other WPs).
 */
@Injectable()
export class ScopeGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context
      .switchToHttp()
      .getRequest<AuthenticatedRequest>();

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

    const requiredScopes = this.reflector.getAllAndOverride<Scope[]>(
      SCOPES_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!requiredScopes?.length) {
      return true;
    }

    const legacyPermissions = this.reflector.getAllAndOverride<string[]>(
      PERMISSIONS_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (legacyPermissions?.length) {
      return true;
    }

    const principal = request.principal;
    if (!principal) {
      throw new UnauthorizedException({
        code: 'UNAUTHENTICATED',
        message: 'No verified principal on request',
      });
    }

    // Admin role or wildcard scope bypasses specific scope requirements
    const roleName = (principal.roles[0] || '').toLowerCase();
    if (
      roleName === 'admin' ||
      roleName === 'administrator' ||
      principal.scopes.has('*' as Scope)
    ) {
      return true;
    }

    for (const scope of requiredScopes) {
      if (!hasScope(principal, scope)) {
        throw new ForbiddenException({
          code: 'INSUFFICIENT_SCOPE',
          message: `Scope ${scope} required`,
          requiredScope: scope,
        });
      }
    }
    return true;
  }
}
