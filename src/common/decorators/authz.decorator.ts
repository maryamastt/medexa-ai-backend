import { SetMetadata } from '@nestjs/common';
import { Scope } from '../auth/scopes';

export const PUBLIC_KEY = 'authz:public';
export const SCOPES_KEY = 'authz:scopes';
export const ANY_SCOPES_KEY = 'authz:scopes:any';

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

/**
 * Declares scopes of which the caller must hold **at least one**. Disjunctive.
 *
 * ── Why this exists rather than widening `RequireScopes` ───────────────────
 * `RequireScopes` is conjunctive, matching the specification's `required_scopes`
 * semantics, and that is the right default: an endpoint that needs two
 * authorities should demand both. Overloading it with an "or" mode would make
 * every existing call site's meaning depend on a flag, which is how an
 * authorization check quietly becomes weaker than it reads.
 *
 * The narrow, honest use for disjunction is *one authority with two names* —
 * a scope being renamed toward the specification while the old name is still
 * provisioned. That is a migration, and it should look like one in the code:
 * a reader seeing `RequireAnyScope(A, B)` should conclude "A and B are the same
 * permission", because that is the only situation this decorator is for.
 *
 * It is deliberately not a general "any of these roles" mechanism. Two scopes
 * that mean genuinely different things must not share a route.
 */
export const RequireAnyScope = (
  ...scopes: Scope[]
): MethodDecorator & ClassDecorator => SetMetadata(ANY_SCOPES_KEY, scopes);
