import type { Principal } from '../../common/auth/principal';

/**
 * Audit actor of record. Prefers the provisioned user id, falls back to the
 * token subject. Never a client-supplied `x-actor` header — finding C8 noted
 * that the actor written into the audit trail was caller-chosen.
 *
 * Extracted from `preauth.controller.ts` so the canonical
 * `orders/:id/authorization/*` surface resolves the actor by the same rule.
 * Two controllers with two copies of this would be two audit policies.
 */
export function actorOf(principal: Principal): string {
  return principal.userId ?? principal.subject;
}
