/** Ledger item #3 — swap when real BRVR register is imported. */
export const MOCK_REGISTER_VERSION = 'MOCK-DEV-0';

export const BRVR_REQUIRED_FIX: Record<string, string> = {
  'ECL-VR-017':
    "Ensure one diagnosis in the array has Type = 'Principal'.",
  'ECL-VR-014':
    'Recalculate Activity amounts so Gross >= PatientShare + Net.',
  'ECL-VR-043': 'Ensure Clinician ID matches format DHA-P-#######.',
};

export const MOCK_BRVR_RULES = [
  {
    eclVrId: 'ECL-VR-017',
    object: 'Diagnosis',
    element: 'Type',
    rule: 'A claim must have exactly one Principal Diagnosis.',
    transactions: ['Claim.Submission'],
    local: true,
  },
  {
    eclVrId: 'ECL-VR-014',
    object: 'Claim',
    element: 'Gross',
    rule: 'Gross amount must be greater than or equal to PatientShare + Net.',
    transactions: ['Claim.Submission'],
    local: true,
  },
  {
    eclVrId: 'ECL-VR-043',
    object: 'Activity',
    element: 'Clinician',
    rule: 'Clinician ID must be a valid DHA license format.',
    transactions: ['Claim.Submission'],
    local: true,
  },
] as const;

export const DHA_LICENSE_PATTERN = /^DHA-P-\d{7}$/;
