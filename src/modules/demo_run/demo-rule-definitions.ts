import {
  DEMO_RUN_PAYER_CODE,
  DEMO_RUN_TENANT_ID,
} from './demo-run.constants';

/** Preserve the deterministic UUID algorithm used by the original demo seed. */
export function stableDemoUuid(seed: string): string {
  const hex = seed.replace(/[^a-f0-9]/gi, '').padEnd(32, '0').slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export const DEMO_EXECUTABLE_RULE_DEFINITIONS = [
  {
    id: stableDemoUuid('demo-rule-elig-001'),
    tenantId: DEMO_RUN_TENANT_ID,
    code: 'DEMO-ELIG-001',
    source: 'Medexa',
    payer: DEMO_RUN_PAYER_CODE,
    workflowStep: 'Eligibility',
    scope: 'Tenant',
    condition: '',
    handling: 'Pass if eligible',
    provenance: 'Seeded for demo run',
    status: 'Active',
    procedureCodes: ['99213'],
    effectiveFrom: '2026-01-01',
    version: {
      id: stableDemoUuid('demo-rule-version-elig-001-v1'),
      version: 1,
      rulesetVersion: '1.0.0',
      effectiveDate: '2026-01-01',
      condition: '',
      outcome: 'Pass',
      reasonCode: 'ELIGIBLE',
      text: 'Coverage active for procedure',
    },
  },
  {
    id: stableDemoUuid('demo-rule-pa-001'),
    tenantId: DEMO_RUN_TENANT_ID,
    code: 'DEMO-PA-001',
    source: 'Medexa',
    payer: DEMO_RUN_PAYER_CODE,
    workflowStep: 'Pre-Authorization',
    scope: 'Tenant',
    condition: '',
    handling: 'Flag for review when auth required',
    provenance: 'Seeded for demo run',
    status: 'Active',
    procedureCodes: ['99213'],
    effectiveFrom: '2026-01-01',
    version: {
      id: stableDemoUuid('demo-rule-version-pa-001-v1'),
      version: 1,
      rulesetVersion: '1.0.0',
      effectiveDate: '2026-01-01',
      condition: '',
      outcome: 'Pass',
      reasonCode: 'AUTH_APPROVED',
      text: 'Pre-authorization approved for medical necessity',
    },
  },
] as const;

