import {
  TEMPORARY_ELIGIBILITY_QA_TENANT_ID,
  TEMPORARY_ELIGIBILITY_QA_USER_SUB,
} from '../../../common/tenancy/eligibility-qa-ingress-credentials';

/** Fixed Aurora QA tenant id (must match Eligibility QA ingress binding). */
export const ELIGIBILITY_QA_CANONICAL_TENANT_ID =
  TEMPORARY_ELIGIBILITY_QA_TENANT_ID;

export const ELIGIBILITY_QA_CANONICAL_TENANT_SLUG = 'eligibility-qa' as const;
export const ELIGIBILITY_QA_CANONICAL_TENANT_NAME = 'Eligibility QA' as const;
export const ELIGIBILITY_QA_CANONICAL_TENANT_STATUS = 'ACTIVE' as const;

/** Cognito subject forced by Eligibility QA ingress. */
export const ELIGIBILITY_QA_CANONICAL_COGNITO_SUB =
  TEMPORARY_ELIGIBILITY_QA_USER_SUB;

export const ELIGIBILITY_QA_CANONICAL_USER_EMAIL =
  'eligibility.qa@medexa.local' as const;
export const ELIGIBILITY_QA_CANONICAL_USER_DISPLAY_NAME =
  'Eligibility QA Reviewer' as const;
export const ELIGIBILITY_QA_CANONICAL_USER_STATUS = 'ACTIVE' as const;

export const ELIGIBILITY_QA_CANONICAL_ROLE_KEY =
  'eligibility_qa_reviewer' as const;
export const ELIGIBILITY_QA_CANONICAL_ROLE_NAME =
  'ELIGIBILITY_QA_REVIEWER' as const;

/** Minimum scopes for Check-In / WP-168 Eligibility reviewer E2E (no wildcards). */
export const ELIGIBILITY_QA_CANONICAL_ROLE_SCOPES = [
  'eligibility:read',
  'eligibility:run',
  'eligibility:bypass',
  'visits:write',
] as const;

export type EligibilityQaCanonicalRoleScope =
  (typeof ELIGIBILITY_QA_CANONICAL_ROLE_SCOPES)[number];

export const ELIGIBILITY_QA_MODE_ENV = 'ELIGIBILITY_QA_MODE' as const;
export const ALLOW_ELIGIBILITY_QA_SEED_ENV =
  'ALLOW_ELIGIBILITY_QA_SEED' as const;
