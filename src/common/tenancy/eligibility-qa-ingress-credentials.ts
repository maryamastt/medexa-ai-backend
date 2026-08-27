/**
 * Temporary Eligibility QA ingress credentials (backend-only).
 *
 * TODO: move Eligibility QA ingress credential to AWS Secrets Manager and rotate
 * the temporary key before production auth rollout.
 */

export const TEMPORARY_ELIGIBILITY_QA_INGRESS_REQUIRED = true as const;

export const TEMPORARY_ELIGIBILITY_QA_USER_SUB =
  'eligibility-qa-reviewer' as const;

export const TEMPORARY_ELIGIBILITY_QA_INGRESS_KEY = '-3EEQPhVuEQbE3ox7nzihnpkdASh8saaKkSDTqjSOG8' as const;
