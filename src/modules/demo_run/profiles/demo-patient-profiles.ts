import { MOCK_SCENARIOS } from '../../eligibility/adapters/mock-payer.adapter';

export type DemoRemittanceKnobs = {
  payRatio: number;
  denialCode?: string;
  adjustmentReason?: string;
};

export type DemoClinicalFacts = {
  netAed: number;
  cptCode: string;
  diagnosisCode: string;
  diagnosisDescription: string;
  authRequired: boolean;
  priorAuthNumber?: string;
  docReady: boolean;
  missingDocLabels?: string[];
  billedUnits?: number;
  authorizedUnits?: number;
};

export type DemoPatientProfile = {
  key: string;
  patientName: string;
  emiratesId: string;
  mrn: string;
  memberId: string;
  gender: string;
  dateOfBirth: string;
  payerMockKey: string;
  clinicalFacts: DemoClinicalFacts;
  remittanceKnobSets: DemoRemittanceKnobs[];
};

export const DEMO_PATIENT_PROFILES: readonly DemoPatientProfile[] = [
  {
    key: 'DEMO-1',
    patientName: 'Fatima Al Maktoum',
    emiratesId: '784-1988-7100001-1',
    mrn: 'DEMO-MRN-1',
    memberId: 'DEMO-MEM-1',
    gender: 'Female',
    dateOfBirth: '1988-03-15',
    payerMockKey: 'eligible',
    clinicalFacts: {
      netAed: 350,
      cptCode: '99213',
      diagnosisCode: 'J02.9',
      diagnosisDescription: 'Acute pharyngitis, unspecified',
      authRequired: false,
      docReady: true,
    },
    remittanceKnobSets: [{ payRatio: 1.0 }],
  },
  {
    key: 'DEMO-2',
    patientName: 'Omar Al Nuaimi',
    emiratesId: '784-1989-7100002-2',
    mrn: 'DEMO-MRN-2',
    memberId: 'DEMO-MEM-2',
    gender: 'Male',
    dateOfBirth: '1989-07-22',
    payerMockKey: 'auth_required',
    clinicalFacts: {
      netAed: 350,
      cptCode: '99213',
      diagnosisCode: 'J02.9',
      diagnosisDescription: 'Acute pharyngitis, unspecified',
      authRequired: true,
      priorAuthNumber: 'PA-DEMO-2',
      docReady: false,
      missingDocLabels: ['Clinical notes'],
    },
    remittanceKnobSets: [{ payRatio: 0.85, denialCode: 'PRCE-002' }, { payRatio: 1.0 }],
  },
  {
    key: 'DEMO-3',
    patientName: 'Layla Al Qasimi',
    emiratesId: '784-1990-7100003-3',
    mrn: 'DEMO-MRN-3',
    memberId: 'DEMO-MEM-3',
    gender: 'Female',
    dateOfBirth: '1990-11-08',
    payerMockKey: 'eligible',
    clinicalFacts: {
      netAed: 350,
      cptCode: '99213',
      diagnosisCode: 'J02.9',
      diagnosisDescription: 'Acute pharyngitis, unspecified',
      authRequired: true,
      priorAuthNumber: 'PA-DEMO-3',
      docReady: true,
    },
    remittanceKnobSets: [{ payRatio: 0, denialCode: 'PRCE-002' }, { payRatio: 1.0 }],
  },
  {
    key: 'DEMO-4',
    patientName: 'Hassan Al Ketbi',
    emiratesId: '784-1991-7100004-4',
    mrn: 'DEMO-MRN-4',
    memberId: 'DEMO-MEM-4',
    gender: 'Male',
    dateOfBirth: '1991-05-30',
    payerMockKey: 'eligible',
    clinicalFacts: {
      netAed: 350,
      cptCode: '99213',
      diagnosisCode: 'J02.9',
      diagnosisDescription: 'Acute pharyngitis, unspecified',
      authRequired: true,
      priorAuthNumber: 'PA-DEMO-4-PARTIAL',
      docReady: true,
      billedUnits: 2,
      authorizedUnits: 1,
    },
    remittanceKnobSets: [
      { payRatio: 0.6, denialCode: 'CO-151' },
      { payRatio: 0.6, denialCode: 'CO-151' },
      { payRatio: 1.0 },
    ],
  },
] as const;

export function findDemoProfileByEmiratesId(emiratesId: string): DemoPatientProfile | undefined {
  const normalized = emiratesId.trim();
  return DEMO_PATIENT_PROFILES.find((p) => p.emiratesId === normalized);
}

export function findDemoProfileByKey(key: string): DemoPatientProfile | undefined {
  return DEMO_PATIENT_PROFILES.find((p) => p.key === key);
}

/** Used by EligibilityService when DEMO_RUN_ENABLED — maps demo EID to payer mock scenario key. */
export function resolveDemoPayerScenario(emiratesId: string | null | undefined): string | null {
  if (!emiratesId?.trim()) return null;
  const profile = findDemoProfileByEmiratesId(emiratesId.trim());
  if (!profile) return null;
  const key = profile.payerMockKey.toLowerCase();
  return MOCK_SCENARIOS.has(key) ? key : 'eligible';
}
