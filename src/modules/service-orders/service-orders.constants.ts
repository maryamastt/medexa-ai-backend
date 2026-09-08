/** WP-172/WP-174 service-order release/auth canonical strings (repository convention). */
export const ServiceOrderReleaseState = {
  Blocked: 'Blocked',
  Released: 'Released',
  PendingPatient: 'PendingPatient',
} as const;

export const ServiceOrderAuthRequirement = {
  UnableToDetermine: 'UnableToDetermine',
  Required: 'Required',
  NotRequired: 'NotRequired',
  Conditional: 'Conditional',
  ManualVerification: 'ManualVerification',
} as const;

/** WP-174 canonical patient decisions — persisted verbatim. */
export const PatientDecision = {
  ProceedSelfPay: 'ProceedSelfPay',
  Decline: 'Decline',
  Deferred: 'Deferred',
} as const;

export const PATIENT_DECISION_VALUES = Object.values(PatientDecision);

/**
 * Canonical time-based CPT codes — migration/seed reference only.
 * Runtime billing decisions MUST read dict_cpt.is_time_based from the database.
 */
export const SEED_TIME_BASED_CPT_CODES = [
  '97110',
  '97112',
  '97116',
  '97140',
  '97530',
  '97032',
  '97035',
  '90901',
  '95851',
] as const;

export const SEED_TIME_MINIMUM_MINUTES = 13;
export const SEED_TIME_UNIT_MINUTES = 15;
