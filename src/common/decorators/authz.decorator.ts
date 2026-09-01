import { SetMetadata } from '@nestjs/common';
import { Scope } from '../auth/scopes';

export const PUBLIC_KEY = 'authz:public';
export const SCOPES_KEY = 'authz:scopes';

/**
 * Marks a handler as reachable without authentication.
 *
 * Finding C5's root cause was a *default-allow* authorization guard: an
 * undecorated handler was open. That is the wrong default, because every new
 * endpoint is then unprotected until somebody notices, and nothing signals it.
 *
 * Inverted here — `PermissionGuard` denies any handler that declares neither
 * `@Public()` nor `@RequireScopes()`. Openness must now be written down, which
 * makes it reviewable in a diff.
 */
export const Public = (): MethodDecorator & ClassDecorator =>
  SetMetadata(PUBLIC_KEY, true);

/**
 * Declares the scopes a caller must hold. Conjunctive: all listed scopes are
 * required, matching the API Specification's `required_scopes` semantics.
 */
export const RequireScopes = (
  ...scopes: Scope[]
): MethodDecorator & ClassDecorator => SetMetadata(SCOPES_KEY, scopes);
