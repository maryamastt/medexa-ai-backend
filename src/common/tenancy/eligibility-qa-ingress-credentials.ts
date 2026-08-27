/**
 * Temporary Eligibility QA ingress credentials (backend-only).
 *
 * TODO: move Eligibility QA ingress credential and QA tenant id to AWS Secrets
 * Manager / config and rotate the temporary key before production auth rollout.
 */

export const TEMPORARY_ELIGIBILITY_QA_INGRESS_REQUIRED = true as const;

export const TEMPORARY_ELIGIBILITY_QA_USER_SUB =
  'eligibility-qa-reviewer' as const;

export const TEMPORARY_ELIGIBILITY_QA_TENANT_ID =
  '0ba0e864-a355-4ee1-8542-1c7f2f3ca492' as const;

export const TEMPORARY_ELIGIBILITY_QA_INGRESS_KEY = '-3EEQPhVuEQbE3ox7nzihnpkdASh8saaKkSDTqjSOG8' as const;
