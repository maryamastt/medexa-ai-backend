import type { AuthenticatedAccount } from '../../modules/accounts/accounts.service';
import type { Principal } from './principal';
import { toScopeSet } from './scopes';

/** Dev-local synthetic account when no provisioned row exists. */
export type SoftAccount = {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  cognitoSub: string;
  tenant: { id: string; name: string; slug: string };
  role: { name: string };
  permissions: string[];
};

export type PrincipalAccount = AuthenticatedAccount | SoftAccount;

/**
 * Derive the verified caller identity from a loaded account row.
 * Scopes are never copied from client headers — only from token claims / role projection.
 */
export function buildPrincipal(
  account: PrincipalAccount,
  opts: {
    subject: string;
    authMode: Principal['authMode'];
    tokenId?: string;
  },
): Principal {
  const roles = account.role?.name ? [account.role.name] : [];
  return {
    subject: opts.subject,
    tenantId: account.tenant.id,
    userId: account.id.startsWith('soft:') ? undefined : account.id,
    email: account.email,
    roles,
    scopes: toScopeSet({
      permissions: account.permissions ?? [],
      roles,
    }),
    authMode: opts.authMode,
    tokenId: opts.tokenId,
  };
}
