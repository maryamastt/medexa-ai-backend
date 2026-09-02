import { ROLE_SCOPES, Scope, isKnownScope } from '../../common/auth/scopes';
import type { AuthenticatedUser } from '../eligibility/eligibility.types';
import { DEMO_RUN_CHECKIN_USER_ID, DEMO_RUN_TENANT_ID, resolveDemoCheckInUserId } from '../demo_run/demo-run.constants';

export type LivePipelineLabActor = {
  tenantId: string;
  subject: string;
  userId: string;
  scopes: string[];
};

const DEFAULT_LAB_SCOPES = [...(ROLE_SCOPES.coordinator ?? Object.values(Scope))];

export function defaultLabScopes(): string[] {
  return DEFAULT_LAB_SCOPES;
}

/** Dev soft-auth (`permissions: ['*']`) → coordinator desk scopes for PreauthAgent. */
export function labActorFromUser(
  user: AuthenticatedUser | undefined,
  tenantId = DEMO_RUN_TENANT_ID,
): LivePipelineLabActor {
  const perms = user?.permissions ?? [];
  let scopes: string[];
  if (perms.includes('*')) {
    scopes = DEFAULT_LAB_SCOPES;
  } else {
    scopes = perms.filter((p): p is Scope => isKnownScope(p));
    if (!scopes.length) scopes = DEFAULT_LAB_SCOPES;
  }
  const userId = resolveDemoCheckInUserId(user);
  return {
    tenantId,
    subject: userId,
    userId,
    scopes,
  };
}

export function actorAsEligibilityUser(actor: LivePipelineLabActor): AuthenticatedUser {
  return {
    id: actor.userId,
    email: 'live-pipeline@medexa.local',
    tenant: { id: actor.tenantId, name: 'Demo', slug: 'demo' },
    role: { name: 'coordinator' },
    permissions: actor.scopes,
  };
}
