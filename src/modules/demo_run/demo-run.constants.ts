import { isUuid } from '../../common/tenancy/tenant-context';
import { ROLE_SCOPES } from '../../common/auth/scopes';

export const DEMO_RUN_TENANT_ID = '00000000-0000-4000-8000-000000000001';

export const DEMO_RUN_FACILITY_ID = 'DHA-F-DEMO-0001';

export const DEMO_RUN_PAYER_CODE = 'NEXTCARE-DEMO';

export const DEMO_RUN_APP_USER_ID = '00000000-0000-4000-8000-000000000010';

/** Matches frontend ELIGIBILITY_MOCK_USER_SUB for check-in proxy. */
export const DEMO_RUN_CHECKIN_USER_SUB = 'eligibility-qa-reviewer';

export const DEMO_RUN_CHECKIN_USER_ID = '00000000-0000-4000-8000-000000000011';

export const DEMO_RUN_ELIGIBILITY_ROLE_ID = '00000000-0000-4000-8000-000000000012';

/** Coordinator desk scopes — required by PreauthAgent authority checks. */
export const DEMO_AGENT_SCOPES: readonly string[] =
  ROLE_SCOPES.coordinator ?? ['preauth:read', 'preauth:write', 'agent:run'];

export function isDemoRunEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const explicitSetting = env.DEMO_RUN_ENABLED?.trim().toLowerCase();
  if (explicitSetting !== undefined && explicitSetting !== 'true') {
    return false;
  }

  return (
    env.PAYER_PROVIDER?.trim().toLowerCase() === 'mock' &&
    env.DEPLOYMENT_ENVIRONMENT?.trim().toLowerCase() === 'development' &&
    env.ELIGIBILITY_QA_MODE?.trim().toLowerCase() === 'true'
  );
}

/** Soft-auth ids (soft:*) are not valid visit.checked_in_by UUIDs — use seeded demo desk user. */
export function resolveDemoCheckInUserId(user?: { id?: string | null }): string {
  const id = user?.id?.trim();
  return id && isUuid(id) ? id : DEMO_RUN_CHECKIN_USER_ID;
}

export type DemoRunState = {
  profileKey: string;
  eraIteration: number;
  lastRemittanceKnobIndex?: number;
};

export function parseDemoRunState(overrideReason: unknown): DemoRunState | null {
  if (!overrideReason || typeof overrideReason !== 'object') return null;
  const demoRun = (overrideReason as { demoRun?: DemoRunState }).demoRun;
  if (!demoRun?.profileKey) return null;
  return demoRun;
}

export function mergeDemoRunState(
  overrideReason: unknown,
  patch: Partial<DemoRunState>,
): Record<string, unknown> {
  const base =
    overrideReason && typeof overrideReason === 'object'
      ? { ...(overrideReason as Record<string, unknown>) }
      : {};
  const current = parseDemoRunState(base) ?? { profileKey: patch.profileKey ?? '', eraIteration: 0 };
  return {
    ...base,
    demoRun: { ...current, ...patch },
  };
}
