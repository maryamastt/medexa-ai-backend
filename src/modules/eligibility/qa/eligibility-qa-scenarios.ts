import { VisitType } from '../eligibility.types';

/**
 * In-repo Eligibility QA scenario definitions.
 *
 * This file is the single source of truth in this worktree for synthetic
 * Eligibility QA patients/coverages mapped to production RCM references
 * (RCM-SCN-001, 002, 025, 026). There is no separate production RCM JSON
 * fixture checked into this repository.
 */
export type EligibilityQaScenarioKey =
  | 'ELIGIBLE'
  | 'NOT_ELIGIBLE'
  | 'AMBIGUOUS'
  | 'PENDING'
  | 'EMERGENCY_BYPASS';

export type EligibilityQaPayerScenario = 'eligible' | 'multiple_records' | 'timeout';
export type EligibilityQaCoverageWindow = 'ACTIVE' | 'EXPIRED';

export interface EligibilityQaScenario {
  key: EligibilityQaScenarioKey;
  rcmReference: string;
  emiratesId: string;
  mrn: string;
  patientName: string;
  dateOfBirth: string;
  gender: string;
  memberId: string;
  planMarker: string;
  payerScenario: EligibilityQaPayerScenario;
  coverageStatus: 'ACTIVE' | 'INACTIVE';
  coverageWindow: EligibilityQaCoverageWindow;
  department: string;
  departmentKey: string;
  visitType: VisitType;
  requestedCptCode: '99213';
  serviceDescription: string;
  benefitCategory: string;
}

export const ELIGIBILITY_QA_SCENARIOS: readonly EligibilityQaScenario[] = [
  {
    key: 'ELIGIBLE',
    rcmReference: 'RCM-SCN-002',
    emiratesId: '784-1990-0000000-0',
    mrn: 'QA-1',
    patientName: 'Synthetic Eligibility Patient 1',
    dateOfBirth: '1990-01-01',
    gender: 'Male',
    memberId: 'QA-MEMBER-1',
    planMarker: 'ELIGIBLE',
    payerScenario: 'eligible',
    coverageStatus: 'ACTIVE',
    coverageWindow: 'ACTIVE',
    department: 'General Medicine',
    departmentKey: 'qa-1',
    visitType: VisitType.SCHEDULED,
    requestedCptCode: '99213',
    serviceDescription: 'Established patient outpatient visit',
    benefitCategory: 'Evaluation and Management',
  },
  {
    key: 'NOT_ELIGIBLE',
    rcmReference: 'RCM-SCN-001',
    emiratesId: '784-1991-0000001-1',
    mrn: 'QA-2',
    patientName: 'Synthetic Eligibility Patient 2',
    dateOfBirth: '1991-01-01',
    gender: 'Male',
    memberId: 'QA-MEMBER-2',
    planMarker: 'NOT-ELIGIBLE',
    payerScenario: 'eligible',
    coverageStatus: 'INACTIVE',
    coverageWindow: 'EXPIRED',
    department: 'General Medicine',
    departmentKey: 'qa-2',
    visitType: VisitType.SCHEDULED,
    requestedCptCode: '99213',
    serviceDescription: 'Established patient outpatient visit',
    benefitCategory: 'Evaluation and Management',
  },
  {
    key: 'AMBIGUOUS',
    rcmReference: 'RCM-SCN-025',
    emiratesId: '784-1992-0000002-2',
    mrn: 'QA-3',
    patientName: 'Synthetic Eligibility Patient 3',
    dateOfBirth: '1992-01-01',
    gender: 'Male',
    memberId: 'QA-MEMBER-3',
    planMarker: 'AMBIGUOUS',
    payerScenario: 'multiple_records',
    coverageStatus: 'ACTIVE',
    coverageWindow: 'ACTIVE',
    department: 'General Medicine',
    departmentKey: 'qa-3',
    visitType: VisitType.SCHEDULED,
    requestedCptCode: '99213',
    serviceDescription: 'Established patient outpatient visit',
    benefitCategory: 'Evaluation and Management',
  },
  {
    key: 'PENDING',
    rcmReference: 'QA-specific payer timeout',
    emiratesId: '784-1993-0000003-3',
    mrn: 'QA-4',
    patientName: 'Synthetic Eligibility Patient 4',
    dateOfBirth: '1993-01-01',
    gender: 'Male',
    memberId: 'QA-MEMBER-4',
    planMarker: 'PENDING',
    payerScenario: 'timeout',
    coverageStatus: 'ACTIVE',
    coverageWindow: 'ACTIVE',
    department: 'General Medicine',
    departmentKey: 'qa-4',
    visitType: VisitType.SCHEDULED,
    requestedCptCode: '99213',
    serviceDescription: 'Established patient outpatient visit',
    benefitCategory: 'Evaluation and Management',
  },
  {
    key: 'EMERGENCY_BYPASS',
    rcmReference: 'RCM-SCN-026 / RCM-SCN-007',
    emiratesId: '784-1994-0000004-4',
    mrn: 'QA-5',
    patientName: 'Synthetic Eligibility Patient 5',
    dateOfBirth: '1994-01-01',
    gender: 'Male',
    memberId: 'QA-MEMBER-5',
    planMarker: 'EMERGENCY-BYPASS',
    payerScenario: 'timeout',
    coverageStatus: 'ACTIVE',
    coverageWindow: 'ACTIVE',
    department: 'Emergency Medicine',
    departmentKey: 'qa-5',
    visitType: VisitType.EMERGENCY,
    requestedCptCode: '99213',
    serviceDescription: 'Established patient outpatient visit',
    benefitCategory: 'Evaluation and Management',
  },
] as const;

export const ELIGIBILITY_QA_PAYER_SCENARIO_BY_PLAN_MARKER: Readonly<
  Record<string, EligibilityQaPayerScenario>
> = {
  ELIGIBLE: 'eligible',
  'NOT-ELIGIBLE': 'eligible',
  AMBIGUOUS: 'multiple_records',
  PENDING: 'timeout',
  'EMERGENCY-BYPASS': 'timeout',
};
