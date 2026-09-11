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
import {
  ANY_SCOPES_KEY,
  PUBLIC_KEY,
  SCOPES_KEY,
} from '../decorators/authz.decorator';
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
    /*
      Scopes of which any one suffices (`@RequireAnyScope`). Used where one
      authority carries two names during a scope rename — see the decorator.
      Read alongside `requiredScopes`, not instead of it: a route may legitimately
      demand every scope in one set *and* one of another.
    */
    const anyOfScopes = this.reflector.getAllAndOverride<Scope[]>(
      ANY_SCOPES_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (!requiredScopes?.length && !anyOfScopes?.length) {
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

    for (const scope of requiredScopes ?? []) {
      if (!hasScope(principal, scope)) {
        throw new ForbiddenException({
          code: 'INSUFFICIENT_SCOPE',
          message: `Scope ${scope} required`,
          requiredScope: scope,
        });
      }
    }

    if (anyOfScopes?.length) {
      const holdsOne = anyOfScopes.some((scope) => hasScope(principal, scope));
      if (!holdsOne) {
        throw new ForbiddenException({
          code: 'INSUFFICIENT_SCOPE',
          message: `One of the following scopes is required: ${anyOfScopes.join(', ')}`,
          requiredScope: anyOfScopes[0],
          acceptedScopes: anyOfScopes,
        });
      }
    }

    return true;
  }
}
