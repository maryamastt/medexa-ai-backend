import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { AuthenticatedRequest, Principal } from '../auth/principal';
import { requirePrincipal } from '../auth/principal';

/**
 * Injects the verified `Principal`.
 *
 * Handlers use this in place of `@Headers('x-tenant-id')` and
 * `@Headers('x-actor')`. Both of those were client-supplied (findings C2 and
 * C8's actor attribution); this is derived from a verified token, so the actor
 * recorded in the audit trail is the actor who called.
 */
export const CurrentPrincipal = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): Principal =>
    requirePrincipal(ctx.switchToHttp().getRequest<AuthenticatedRequest>()),
);
