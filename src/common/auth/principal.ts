import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';
import { Scope } from './scopes';

/**
 * The authenticated caller.
 *
 * Core CS — this type exists so that "who is calling" and "which tenant"
 * become *derived* values rather than request inputs. Every field here is
 * populated exclusively from a cryptographically verified token (or, in
 * development, from an explicitly-flagged local principal). Nothing on this
 * object is ever read from a client-supplied header on a production path.
 *
 * Compare with the pre-audit design, where `tenantId` arrived as
 * `@Headers('x-tenant-id')` — a value the caller chose. Findings C1 and C2.
 */
export interface Principal {
  /** Cognito `sub` — stable subject identifier. Audit actor of record. */
  readonly subject: string;
  /** Tenant the token was issued for. Authoritative; never header-derived. */
  readonly tenantId: string;
  /** Local user row id when the subject maps to a provisioned user. */
  readonly userId?: string;
  readonly email?: string;
  readonly roles: readonly string[];
  readonly scopes: ReadonlySet<Scope>;
  /**
   * How this principal was established. `dev-local` can only occur when
   * NODE_ENV is development *and* no issuer is configured — the boot assertion
   * in `security.bootstrap.ts` makes that combination impossible elsewhere.
   */
  readonly authMode: 'cognito-jwt' | 'dev-local';
  /** Verified token id (`jti`), for correlating audit records to a session. */
  readonly tokenId?: string;
}

export type AuthenticatedRequest = Request & {
  principal?: Principal;
  /** Retained for compatibility with existing handlers/interceptors. */
  user?: unknown;
  tenant?: unknown;
};

/**
 * Read the principal or fail. Guards populate it; anything downstream that
 * needs identity calls this rather than touching `request.headers`.
 */
export function requirePrincipal(request: AuthenticatedRequest): Principal {
  const principal = request.principal;
  if (!principal) {
    // Reaching here means a handler ran without AuthGuard — a wiring defect,
    // not a client error. Fail closed rather than defaulting to a tenant.
    throw new UnauthorizedException({
      code: 'UNAUTHENTICATED',
      message: 'No verified principal on request',
    });
  }
  return principal;
}

export function hasScope(principal: Principal, scope: Scope): boolean {
  return principal.scopes.has(scope);
}

/** Assert a scope inline — for authority checks inside a service body. */
export function requireScope(principal: Principal, scope: Scope): void {
  if (!principal.scopes.has(scope)) {
    throw new ForbiddenException({
      code: 'INSUFFICIENT_SCOPE',
      message: `Scope ${scope} required`,
      requiredScope: scope,
    });
  }
}

/**
 * Guard against cross-tenant access when a tenant id also appears in a payload
 * or path. The principal's tenant always wins; a mismatch is refused rather
 * than silently reinterpreted, so an attempt is visible in logs.
 */
export function assertSameTenant(principal: Principal, candidate?: string | null): string {
  if (candidate && candidate !== principal.tenantId) {
    throw new ForbiddenException({
      code: 'TENANT_MISMATCH',
      message: 'Resource belongs to a different tenant',
    });
  }
  return principal.tenantId;
}
