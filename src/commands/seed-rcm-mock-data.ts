/**
 * Production-safe RCM mock-data seeder.
 *
 * The default mode is --dry-run. Database mutation is possible only with the
 * explicit --apply flag, after a complete fail-closed preflight. Business rows
 * are never updated or deleted: a compatible row is left unchanged, a missing
 * row is inserted, and any identity/content conflict aborts the run.
 *
 * Usage:
 *   node dist/commands/seed-rcm-mock-data.js --dry-run
 *   node dist/commands/seed-rcm-mock-data.js --apply
 */

import 'dotenv/config';
import { createHash } from 'crypto';
import { Pool, PoolClient, QueryResult, type PoolConfig } from 'pg';
import { createDatabasePoolConfig, type DatabaseSettings } from '../infrastructure/prisma/database-pool-config';
import {
  ConsultationNoteStatus,
  ScribeSessionStatus,
  ScribeSessionType,
} from '../modules/ambient-listening/ambient-listening.enums';
import {
  LEGAL_NOTE_KIND,
  LEGAL_NOTE_SECTIONS,
  LegalNoteSection,
} from '../modules/clinical-documentation/consultation-note.constants';
import { ConsultationNoteContentHashService } from '../modules/clinical-documentation/services/consultation-note-content-hash.service';
import {
  EligibilityCheckResult,
  EligibilityCheckType,
  EligibilityOutcome,
  EligibilityProcessingStatus,
  NetworkStatus,
  VisitType,
} from '../modules/eligibility/eligibility.types';
import { CHECK_WEIGHTS } from '../modules/eligibility/services/eligibility-rules';
import { decryptPhi, encryptPhi, hashPhi } from '../infrastructure/database/phi-crypto';
import {
  DocumentKind as PreauthDocumentKind,
  PayerDecision,
  ReleaseState,
  ReviewStatus,
  SubmissionStatus,
} from '../modules/preauth/constants/preauth-enums';
import { evaluateReleaseGate } from '../modules/preauth/domain/release-gate';
import {
  AuthRequirement,
  DocumentState,
  RuleLayer,
  RuleLayerOutcome,
} from '../modules/rules/constants/rule-enums';
import { generatedExpressionMatches } from './live-aurora-drift';
import { inspectAuthoritativeSeedSchema } from './seed-schema-preflight';
import { QueryStatus } from '@prisma/client';
import { ADDENDUM_NOTE_KIND, ADDENDUM_NOTE_STATUS, ADDENDUM_SECTION, DOCUMENTATION_QUERY_REASONS } from '../modules/clinical-documentation/documentation-query.constants';
import { RecoveryReason } from '../modules/denials/dto/create-recovery.dto';
import { ComplaintCategory, ComplaintIntakeSource } from '../modules/denials/dto/create-complaint.dto';

export type SeedMode = 'dry-run' | 'apply';
export type SeedValue = string | number | boolean | Date | Buffer | null | Record<string, unknown> | readonly unknown[];

export interface SeedIdentity {
  readonly [column: string]: SeedValue;
}

export interface SeedRow {
  key: string;
  table: string;
  scenario: string;
  values: Record<string, SeedValue>;
  identities: SeedIdentity[];
  ignoreColumns?: readonly string[];
  comparators?: Record<string, (actual: unknown) => boolean>;
}

export interface PreflightResult {
  missingKeys: string[];
  unchangedKeys: string[];
  conflicts: string[];
}

export interface SeedRunReport {
  mode: SeedMode;
  inserted: number;
  unchanged: number;
  conflict: number;
  plannedInserts: number;
  tables: Record<string, { expected: number; verified: number }>;
  scenarios: Record<string, { expected: number; verified: number }>;
}

export interface SqlClient {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<T>>;
}

export interface SeedAdapter<Client = SqlClient> {
  preflight(client: Client, manifest: readonly SeedRow[], lockRows: boolean): Promise<PreflightResult>;
  insert(client: Client, row: SeedRow): Promise<void>;
  assert(client: Client, manifest: readonly SeedRow[]): Promise<void>;
  transaction<T>(client: Client, work: (transactionClient: Client) => Promise<T>): Promise<T>;
}

export const TENANT_ID = process.env.PRODUCTION_FALLBACK_TENANT_ID?.trim()
  || '00000000-0000-4000-8000-000000000001';
export const FACILITY_ID = '22222222-2222-4222-8222-222222222222';
export const FACILITY_CODE = 'PROD-CLINIC-001';
export const CLINICIAN_USER_ID = '11111111-1111-4111-8111-111111111111';
export const REVIEWER_USER_ID = '33333333-3333-4333-8333-333333333333';

const SEED_AT = new Date('2026-08-10T08:00:00.000Z');
const SERVICE_DATE = '2026-08-10';
const DEPARTMENT = 'OUTPATIENT';
const DEPARTMENT_KEY = 'RCM-MOCK-OUTPATIENT';
const CREATED_BY = 'rcm-mock-seeder';

export function makeUuid(prefix: string, index: number): string {
  if (!/^[0-9a-f]{1,4}$/i.test(prefix)) {
    throw new Error(`Invalid UUID group prefix: ${prefix}`);
  }
  const group = prefix.toLowerCase().padEnd(4, '0');
  return `00000000-0000-4000-${group}-${index.toString(16).padStart(12, '0')}`;
}

export function stableUuid(label: string): string {
  const hex = createHash('sha256').update(`medexa-rcm-mock:${label}`, 'utf8').digest('hex').slice(0, 32).split('');
  hex[12] = '4';
  hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const value = hex.join('');
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

export const UUID_PREFIX = {
  PATIENT: 'a', COVERAGE: 'b', VISIT: 'c', ELIG_CHECK: 'd', ENCOUNTER: 'e',
  SCRIBE: 'f', NOTE: '1', ORDER: '2', AUTH: '3', CASE: '4', LINE: '5',
  DIAG: '6', CLAIM: '7', PAYLOAD: '8', REMIT: '9', REMIT_LINE: '91',
  RECON: '92', VARIANCE: '93', DENIAL: '95', APPEAL: '96', EVIDENCE: '97',
  ITEM: '98', BENEFIT: '99',
} as const;

export const PAYER_IDS = {
  DAMAN: '55555555-5555-4555-8555-000000000001',
  THIQAH: '55555555-5555-4555-8555-000000000002',
  AXA: '55555555-5555-4555-8555-000000000003',
  METLIFE: '55555555-5555-4555-8555-000000000004',
  GOV: '55555555-5555-4555-8555-000000000005',
  SELFPAY: '55555555-5555-4555-8555-000000000006',
} as const;

export const TPA_IDS = {
  NAS: '66666666-6666-4666-8666-000000000001',
  MEDNET: '66666666-6666-4666-8666-000000000002',
} as const;

export interface SyntheticPatientProfile {
  idx: number;
  fullName: string;
  dob: string;
  gender: 'MALE' | 'FEMALE';
  mrn: string;
  emiratesId: string;
  payerId: string;
  packageName: string;
  memberId: string;
  effectiveFrom: string;
  effectiveTo: string;
  status: 'ACTIVE' | 'EXPIRED' | 'NOT_FOUND';
  copayAed: number;
  limitAed: number;
}

export const SYNTHETIC_PATIENTS: SyntheticPatientProfile[] = [
  { idx: 1, fullName: 'Fatima Al-Hashimi', dob: '1985-04-12', gender: 'FEMALE', mrn: 'MRN-DXB-00101', emiratesId: '784-1985-1100101-1', payerId: PAYER_IDS.DAMAN, packageName: 'DAMAN-PREMIER', memberId: 'DAM-MEM-00101', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 25, limitAed: 250000 },
  { idx: 2, fullName: 'Rashid Salem Al-Nuaimi', dob: '1990-11-23', gender: 'MALE', mrn: 'MRN-DXB-00102', emiratesId: '784-1990-1100102-2', payerId: PAYER_IDS.THIQAH, packageName: 'THIQAH-VIP', memberId: 'THQ-MEM-00102', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 0, limitAed: 500000 },
  { idx: 3, fullName: 'Maryam Bin-Thani', dob: '1978-02-14', gender: 'FEMALE', mrn: 'MRN-DXB-00103', emiratesId: '784-1978-1100103-3', payerId: PAYER_IDS.AXA, packageName: 'ENAYA-GOLD', memberId: 'AXA-MEM-00103', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 50, limitAed: 300000 },
  { idx: 4, fullName: 'Layla Hassan Al-Marri', dob: '1982-07-19', gender: 'FEMALE', mrn: 'MRN-DXB-00104', emiratesId: '784-1982-1100104-4', payerId: PAYER_IDS.DAMAN, packageName: 'DAMAN-PREMIER', memberId: 'DAM-MEM-00104', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 25, limitAed: 200000 },
  { idx: 5, fullName: 'Khalid Al-Nuaimi', dob: '1965-09-30', gender: 'MALE', mrn: 'MRN-DXB-00105', emiratesId: '784-1965-1100105-5', payerId: PAYER_IDS.METLIFE, packageName: 'BASIC-DHA', memberId: 'MET-MEM-00105', effectiveFrom: '2025-01-01', effectiveTo: '2026-06-30', status: 'EXPIRED', copayAed: 50, limitAed: 150000 },
  { idx: 6, fullName: 'Zainab Al-Khoori', dob: '1995-12-05', gender: 'FEMALE', mrn: 'MRN-DXB-00106', emiratesId: '784-1995-1100106-6', payerId: PAYER_IDS.AXA, packageName: 'BASIC-DHA', memberId: 'AXA-UNK-99999', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'NOT_FOUND', copayAed: 50, limitAed: 100000 },
  { idx: 7, fullName: 'Sultan Al-Shamsi', dob: '1972-03-18', gender: 'MALE', mrn: 'MRN-DXB-00107', emiratesId: '784-1972-1100107-7', payerId: PAYER_IDS.GOV, packageName: 'ENAYA-GOLD', memberId: 'GOV-MEM-00107', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 0, limitAed: 500000 },
  { idx: 8, fullName: 'Amina Al-Falasi', dob: '1988-06-22', gender: 'FEMALE', mrn: 'MRN-DXB-00108', emiratesId: '784-1988-1100108-8', payerId: PAYER_IDS.DAMAN, packageName: 'BASIC-DHA', memberId: 'DAM-MEM-00108', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 25, limitAed: 10000 },
  { idx: 9, fullName: 'Omar Al-Zaabi', dob: '1993-01-15', gender: 'MALE', mrn: 'MRN-DXB-00109', emiratesId: '784-1993-1100109-9', payerId: PAYER_IDS.DAMAN, packageName: 'DAMAN-PREMIER', memberId: 'DAM-MEM-00109', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 25, limitAed: 250000 },
  { idx: 10, fullName: 'Huda Al-Mehairi', dob: '1980-10-11', gender: 'FEMALE', mrn: 'MRN-DXB-00110', emiratesId: '784-1980-1100110-0', payerId: PAYER_IDS.METLIFE, packageName: 'ENAYA-GOLD', memberId: 'MET-MEM-00110', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 50, limitAed: 200000 },
  { idx: 11, fullName: 'Mansoor Al-Mazrouei', dob: '1975-05-20', gender: 'MALE', mrn: 'MRN-DXB-00111', emiratesId: '784-1975-1100111-1', payerId: PAYER_IDS.DAMAN, packageName: 'DAMAN-PREMIER', memberId: 'DAM-MEM-00111', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 25, limitAed: 250000 },
  { idx: 12, fullName: 'Sheikha Al-Qasimi', dob: '1992-08-04', gender: 'FEMALE', mrn: 'MRN-DXB-00112', emiratesId: '784-1992-1100112-2', payerId: PAYER_IDS.THIQAH, packageName: 'THIQAH-VIP', memberId: 'THQ-MEM-00112', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 0, limitAed: 500000 },
  { idx: 13, fullName: 'Hamad Al-Kaabi', dob: '1986-12-19', gender: 'MALE', mrn: 'MRN-DXB-00113', emiratesId: '784-1986-1100113-3', payerId: PAYER_IDS.AXA, packageName: 'BASIC-DHA', memberId: 'AXA-MEM-00113', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 50, limitAed: 150000 },
  { idx: 14, fullName: 'Noura Al-Balooshi', dob: '1984-04-27', gender: 'FEMALE', mrn: 'MRN-DXB-00114', emiratesId: '784-1984-1100114-4', payerId: PAYER_IDS.DAMAN, packageName: 'DAMAN-PREMIER', memberId: 'DAM-MEM-00114', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 25, limitAed: 250000 },
  { idx: 15, fullName: 'Saif Al-Ketbi', dob: '1979-09-08', gender: 'MALE', mrn: 'MRN-DXB-00115', emiratesId: '784-1979-1100115-5', payerId: PAYER_IDS.THIQAH, packageName: 'THIQAH-VIP', memberId: 'THQ-MEM-00115', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 0, limitAed: 500000 },
  { idx: 16, fullName: 'Reem Al-Marzouqi', dob: '1991-03-12', gender: 'FEMALE', mrn: 'MRN-DXB-00116', emiratesId: '784-1991-1100116-6', payerId: PAYER_IDS.DAMAN, packageName: 'DAMAN-PREMIER', memberId: 'DAM-MEM-00116', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 25, limitAed: 250000 },
  { idx: 17, fullName: 'Bader Al-Dhaheri', dob: '1968-11-03', gender: 'MALE', mrn: 'MRN-DXB-00117', emiratesId: '784-1968-1100117-7', payerId: PAYER_IDS.GOV, packageName: 'ENAYA-GOLD', memberId: 'GOV-MEM-00117', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 0, limitAed: 400000 },
  { idx: 18, fullName: 'Fatima Al-Suwaidi', dob: '1987-07-25', gender: 'FEMALE', mrn: 'MRN-DXB-00118', emiratesId: '784-1987-1100118-8', payerId: PAYER_IDS.METLIFE, packageName: 'BASIC-DHA', memberId: 'MET-MEM-00118', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 50, limitAed: 150000 },
  { idx: 19, fullName: 'Mohammed Al-Ghafli', dob: '1976-02-09', gender: 'MALE', mrn: 'MRN-DXB-00119', emiratesId: '784-1976-1100119-9', payerId: PAYER_IDS.AXA, packageName: 'BASIC-DHA', memberId: 'AXA-MEM-00119', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 50, limitAed: 150000 },
  { idx: 20, fullName: 'Salma Al-Kendi', dob: '1989-05-16', gender: 'FEMALE', mrn: 'MRN-DXB-00120', emiratesId: '784-1989-1100120-0', payerId: PAYER_IDS.METLIFE, packageName: 'BASIC-DHA', memberId: 'MET-MEM-00120', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 50, limitAed: 150000 },
  { idx: 21, fullName: 'Tariq Mansoor Al-Ali', dob: '1974-08-30', gender: 'MALE', mrn: 'MRN-DXB-00121', emiratesId: '784-1974-1100121-1', payerId: PAYER_IDS.AXA, packageName: 'DAMAN-PREMIER', memberId: 'AXA-MEM-00121', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 50, limitAed: 300000 },
  { idx: 22, fullName: 'Mona Al-Sabah', dob: '1983-01-28', gender: 'FEMALE', mrn: 'MRN-DXB-00122', emiratesId: '784-1983-1100122-2', payerId: PAYER_IDS.DAMAN, packageName: 'DAMAN-PREMIER', memberId: 'DAM-MEM-00122', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 25, limitAed: 250000 },
  { idx: 23, fullName: 'Khalid Al-Hammadi', dob: '1970-12-14', gender: 'MALE', mrn: 'MRN-DXB-00123', emiratesId: '784-1970-1100123-3', payerId: PAYER_IDS.GOV, packageName: 'ENAYA-GOLD', memberId: 'GOV-MEM-00123', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 0, limitAed: 500000 },
  { idx: 24, fullName: 'Shamma Al-Dhaheri', dob: '1994-09-05', gender: 'FEMALE', mrn: 'MRN-DXB-00124', emiratesId: '784-1994-1100124-4', payerId: PAYER_IDS.THIQAH, packageName: 'THIQAH-VIP', memberId: 'THQ-MEM-00124', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 0, limitAed: 500000 },
  { idx: 25, fullName: 'Yousef Al-Mutawa', dob: '1967-06-17', gender: 'MALE', mrn: 'MRN-DXB-00125', emiratesId: '784-1967-1100125-5', payerId: PAYER_IDS.DAMAN, packageName: 'DAMAN-PREMIER', memberId: 'DAM-MEM-00125', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 25, limitAed: 250000 },
  { idx: 26, fullName: 'Salim Al-Busaidi', dob: '1981-03-24', gender: 'MALE', mrn: 'MRN-DXB-00126', emiratesId: '784-1981-1100126-6', payerId: PAYER_IDS.DAMAN, packageName: 'DAMAN-PREMIER', memberId: 'DAM-MEM-00126', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 25, limitAed: 250000 },
  { idx: 27, fullName: 'Alia Al-Mansoori', dob: '1986-10-02', gender: 'FEMALE', mrn: 'MRN-DXB-00127', emiratesId: '784-1986-1100127-7', payerId: PAYER_IDS.AXA, packageName: 'BASIC-DHA', memberId: 'AXA-MEM-00127', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 50, limitAed: 150000 },
  { idx: 28, fullName: 'Adel Al-Rumaithi', dob: '1973-11-29', gender: 'MALE', mrn: 'MRN-DXB-00128', emiratesId: '784-1973-1100128-8', payerId: PAYER_IDS.THIQAH, packageName: 'THIQAH-VIP', memberId: 'THQ-MEM-00128', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 0, limitAed: 500000 },
  { idx: 29, fullName: 'Khawla Al-Qubaisi', dob: '1996-07-14', gender: 'FEMALE', mrn: 'MRN-DXB-00129', emiratesId: '784-1996-1100129-9', payerId: PAYER_IDS.DAMAN, packageName: 'DAMAN-PREMIER', memberId: 'DAM-MEM-00129', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 25, limitAed: 250000 },
  { idx: 30, fullName: 'Hazaa Al-Nuaimi', dob: '1969-04-05', gender: 'MALE', mrn: 'MRN-DXB-00130', emiratesId: '784-1969-1100130-0', payerId: PAYER_IDS.METLIFE, packageName: 'BASIC-DHA', memberId: 'MET-MEM-00130', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 50, limitAed: 200000 },
];

const CLINICAL_PATIENTS = new Set(SYNTHETIC_PATIENTS.map(({ idx }) => idx).filter((idx) => ![5, 6, 8, 9].includes(idx)));
const PRIOR_AUTH_PATIENTS = new Set([1, 3, 4, 10, 11, 12, 13, 14, 21]);
const CLAIM_PATIENTS = new Set([1, 2, 3, 4, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30]);
const REMITTANCE_PATIENTS = new Set([1, 2, 3, 4, 20, 21, 22, 23, 24, 25, 28, 29, 30]);
const RECONCILIATION_PATIENTS = new Set([1, 2, 3, 4, 28]);

interface FinancialScenario {
  grossAed: number;
  patientShareAed: number;
  netAed: number;
}

interface PriorAuthScenario {
  requirement: AuthRequirement;
  reviewStatus: ReviewStatus;
  submissionStatus: SubmissionStatus;
  payerDecision: PayerDecision;
  decisionCode: string | null;
  expiresAt: Date | null;
  forceBlock?: boolean;
}

export interface RcmScenario {
  idx: number;
  key: string;
  cpt: string;
  serviceDescription: string;
  diagnosisCode: string;
  financial: FinancialScenario;
  priorAuth: PriorAuthScenario | null;
  hasClinical: boolean;
  hasClaim: boolean;
  hasRemittance: boolean;
  hasReconciliation: boolean;
}

function cptFor(idx: number): { code: string; description: string } {
  if ([1, 4, 11, 22].includes(idx)) return { code: '70450', description: 'CT head or brain without contrast' };
  if ([3, 12].includes(idx)) return { code: '29881', description: 'Knee arthroscopy with meniscectomy' };
  if ([10, 14, 21, 30].includes(idx)) return { code: '43239', description: 'EGD with biopsy' };
  if ([18, 19].includes(idx)) return { code: '97110', description: 'Therapeutic exercise' };
  return { code: '99214', description: 'Established-patient office visit' };
}

function financialFor(idx: number): FinancialScenario {
  if ([1, 4].includes(idx)) return { grossAed: 1800, patientShareAed: 200, netAed: 1600 };
  if (idx === 2) return { grossAed: 400, patientShareAed: 50, netAed: 350 };
  if (idx === 3) return { grossAed: 4800, patientShareAed: 300, netAed: 4500 };
  if (idx === 20) return { grossAed: 800, patientShareAed: 50, netAed: 750 };
  if (idx === 21) return { grossAed: 2400, patientShareAed: 200, netAed: 2200 };
  if (idx === 22) return { grossAed: 1500, patientShareAed: 100, netAed: 1400 };
  if (idx === 23) return { grossAed: 950, patientShareAed: 50, netAed: 900 };
  if (idx === 24) return { grossAed: 1150, patientShareAed: 50, netAed: 1100 };
  if (idx === 25) return { grossAed: 600, patientShareAed: 50, netAed: 550 };
  if (idx === 28) return { grossAed: 800, patientShareAed: 50, netAed: 750 };
  if (idx === 30) return { grossAed: 1750, patientShareAed: 150, netAed: 1600 };
  return { grossAed: 650, patientShareAed: 50, netAed: 600 };
}

function priorAuthFor(idx: number): PriorAuthScenario | null {
  if (!PRIOR_AUTH_PATIENTS.has(idx)) return null;
  const approved: PriorAuthScenario = {
    requirement: AuthRequirement.REQUIRED,
    reviewStatus: ReviewStatus.ACCEPTED,
    submissionStatus: SubmissionStatus.ACKNOWLEDGED,
    payerDecision: PayerDecision.APPROVED,
    decisionCode: `AUTH-OK-${idx}00`,
    expiresAt: new Date('2026-10-31T23:59:59.000Z'),
  };
  if (idx === 10) return { ...approved, reviewStatus: ReviewStatus.CHANGED, payerDecision: PayerDecision.DENIED, decisionCode: 'DEN-MED-01', expiresAt: null };
  if (idx === 11) return { ...approved, reviewStatus: ReviewStatus.PENDING, submissionStatus: SubmissionStatus.SUBMITTED, payerDecision: PayerDecision.PENDING, decisionCode: null, expiresAt: null };
  if (idx === 12) return { ...approved, decisionCode: 'AUTH-OK-1200', expiresAt: new Date('2026-07-01T23:59:59.000Z'), forceBlock: true };
  if (idx === 13) return { requirement: AuthRequirement.NOT_REQUIRED, reviewStatus: ReviewStatus.NOT_REQUIRED, submissionStatus: SubmissionStatus.READY, payerDecision: PayerDecision.PENDING, decisionCode: 'NOT_REQUIRED', expiresAt: null };
  if (idx === 14) return { ...approved, decisionCode: 'AUTH-OVERTURN-1400' };
  return approved;
}

export function scenarioFor(idx: number): RcmScenario {
  const service = cptFor(idx);
  return {
    idx,
    key: `PAT-${idx.toString().padStart(3, '0')}`,
    cpt: service.code,
    serviceDescription: service.description,
    diagnosisCode: idx % 2 === 0 ? 'I10' : 'R07.9',
    financial: financialFor(idx),
    priorAuth: priorAuthFor(idx),
    hasClinical: CLINICAL_PATIENTS.has(idx),
    hasClaim: CLAIM_PATIENTS.has(idx),
    hasRemittance: REMITTANCE_PATIENTS.has(idx),
    hasReconciliation: RECONCILIATION_PATIENTS.has(idx),
  };
}

function at(hour: number, minute = 0): Date {
  return new Date(`2026-08-10T${hour.toString().padStart(2, '0')}:${minute.toString().padStart(2, '0')}:00.000Z`);
}

function audited(values: Record<string, SeedValue>): Record<string, SeedValue> {
  return { ...values, created_by: CREATED_BY, updated_by: CREATED_BY, created_at: SEED_AT, updated_at: SEED_AT };
}

function timestamps(values: Record<string, SeedValue>): Record<string, SeedValue> {
  return { ...values, created_at: SEED_AT, updated_at: SEED_AT };
}

function seedRow(
  table: string,
  key: string,
  scenario: string,
  values: Record<string, SeedValue>,
  naturalIdentity?: SeedIdentity,
  options: Pick<SeedRow, 'ignoreColumns' | 'comparators'> = {},
): SeedRow {
  const identities: SeedIdentity[] = [];
  if (values.id !== undefined) identities.push({ id: values.id });
  if (naturalIdentity) identities.push(naturalIdentity);
  if (identities.length === 0) throw new Error(`${key} has no stable identity`);
  return { key, table, scenario, values, identities, ...options };
}

function bufferValue(actual: unknown): Buffer | null {
  if (Buffer.isBuffer(actual)) return actual;
  if (typeof actual === 'string' && actual.startsWith('\\x')) return Buffer.from(actual.slice(2), 'hex');
  return null;
}

function encryptedEquals(plaintext: string): (actual: unknown) => boolean {
  return (actual) => decryptPhi(bufferValue(actual)) === plaintext;
}

function requiredEncrypted(value: string): Buffer {
  const encrypted = encryptPhi(value);
  if (!encrypted) throw new Error('Required PHI encryption unexpectedly returned null');
  return encrypted;
}

function noteNarratives(profile: SyntheticPatientProfile): Record<LegalNoteSection, string> {
  return {
    [LegalNoteSection.ChiefComplaint]: `${profile.fullName} presents for evaluation of the documented concern.`,
    [LegalNoteSection.HPI]: 'Symptoms, duration, severity, and relevant context were reviewed with the patient.',
    [LegalNoteSection.Histories]: 'Medical, surgical, medication, allergy, family, and social histories were reviewed.',
    [LegalNoteSection.PhysicalExamination]: 'Focused examination was performed and clinically relevant findings were documented.',
    [LegalNoteSection.MDM]: 'Assessment, differential, treatment options, risks, and follow-up plan were discussed.',
  };
}

interface RemitScenario {
  paidAed: number;
  varianceAed: number;
  denialCode: string | null;
  status: string;
  adjustmentReason: string | null;
}

function remitFor(idx: number, netAed: number): RemitScenario {
  if (idx === 4) return { paidAed: 1000, varianceAed: 600, denialCode: 'CO-45', status: 'VARIANCE', adjustmentReason: 'CO-45: Contractual fee cap' };
  const denials: Record<number, [string, string]> = {
    20: ['PR-27', 'Coverage expired'],
    21: ['CO-50', 'Medical necessity'],
    22: ['CO-252', 'Documentation required'],
    23: ['CO-29', 'Timely filing limit'],
    24: ['CO-4', 'Modifier inconsistent'],
    25: ['CO-18', 'Duplicate submission'],
    30: ['CO-252', 'Documentation required'],
  };
  if (denials[idx]) return { paidAed: 0, varianceAed: netAed, denialCode: denials[idx][0], status: 'DENIED', adjustmentReason: `${denials[idx][0]}: ${denials[idx][1]}` };
  if (idx === 28) return { paidAed: 800, varianceAed: -50, denialCode: null, status: 'VARIANCE', adjustmentReason: 'OVERPAYMENT_RECOVERY: Supplemental incentive payment' };
  return { paidAed: netAed, varianceAed: 0, denialCode: null, status: 'MATCHED', adjustmentReason: null };
}

function tpaForPayer(payerId: string): string | null {
  if (payerId === PAYER_IDS.DAMAN) return TPA_IDS.NAS;
  if (payerId === PAYER_IDS.AXA || payerId === PAYER_IDS.METLIFE) return TPA_IDS.MEDNET;
  return null;
}

export function buildSeedManifest(): SeedRow[] {
  const rows: SeedRow[] = [];
  const add = (row: SeedRow): void => { rows.push(row); };

  add(seedRow('tenant', 'tenant:medexa-prod', 'GLOBAL', timestamps({
    id: TENANT_ID,
    name: 'Medexa Production Clinic',
    facility_license: 'DHA-F-PROD-0001',
    slug: 'medexa-prod',
    status: 'ACTIVE',
    region: 'me-central-1',
    settings: {},
  }), { slug: 'medexa-prod' }));

  add(seedRow('facility', `facility:${FACILITY_CODE}`, 'GLOBAL', timestamps({
    id: FACILITY_ID,
    tenant_id: TENANT_ID,
    code: FACILITY_CODE,
    name: 'Medexa Production Outpatient Facility',
    active: true,
  }), { tenant_id: TENANT_ID, code: FACILITY_CODE }));

  const users = [
    {
      id: CLINICIAN_USER_ID,
      sub: 'clinician-dr-mansouri',
      email: 'dr.mansouri@medexa.com',
      displayName: 'Dr. Fatima Al-Mansouri',
      licence: 'DHA-P-0012345',
    },
    {
      id: REVIEWER_USER_ID,
      sub: 'reviewer-rcm-lead',
      email: 'rcm.reviewer@medexa.com',
      displayName: 'RCM Operational Reviewer',
      licence: null,
    },
  ];
  for (const user of users) {
    add(seedRow('app_user', `app_user:${user.sub}`, 'GLOBAL', audited({
      id: user.id,
      tenant_id: TENANT_ID,
      cognito_sub: user.sub,
      email: user.email,
      display_name: user.displayName,
      dha_licence_id: user.licence,
      status: 'ACTIVE',
      mfa_enabled: false,
    }), { cognito_sub: user.sub }));
  }

  const payers = [
    [PAYER_IDS.DAMAN, 'DAMAN', 'National Health Insurance Company - Daman', 'INSURANCE'],
    [PAYER_IDS.THIQAH, 'THIQAH', 'Thiqah Health Insurance Program', 'GOVERNMENT'],
    [PAYER_IDS.AXA, 'AXA_GULF', 'GIG Gulf (formerly AXA Gulf)', 'INSURANCE'],
    [PAYER_IDS.METLIFE, 'METLIFE', 'MetLife Middle East Healthcare', 'INSURANCE'],
    [PAYER_IDS.GOV, 'DHA_GOV', 'Dubai Health Authority - Enaya / Saada', 'GOVERNMENT'],
    [PAYER_IDS.SELFPAY, 'SELF_PAY', 'Direct Patient Self-Pay', 'SELF_PAY'],
  ] as const;
  for (const [id, code, name, type] of payers) {
    add(seedRow('payer', `payer:${code}`, 'GLOBAL', timestamps({
      id, payer_code: code, name, type, active: true,
    }), { payer_code: code }));
  }

  const tpas = [
    [TPA_IDS.NAS, 'NAS', 'NAS Administration Services'],
    [TPA_IDS.MEDNET, 'MEDNET', 'MedNet Global Healthcare Solutions'],
  ] as const;
  for (const [id, code, name] of tpas) {
    add(seedRow('tpa', `tpa:${code}`, 'GLOBAL', timestamps({
      id, tpa_code: code, name, active: true,
    }), { tpa_code: code }));
  }

  const packages = [
    ['ENAYA-GOLD', 'DHA Enaya Comprehensive Gold Package'],
    ['DAMAN-PREMIER', 'Daman Enhanced Network Premier'],
    ['THIQAH-VIP', 'Thiqah Comprehensive VIP Tier'],
    ['BASIC-DHA', 'Dubai Essential Benefits Plan (EBP)'],
  ] as const;
  for (const [code, description] of packages) {
    add(seedRow('ref_benefit_package', `benefit_package:${code}`, 'GLOBAL', timestamps({
      code, description, active: true,
    }), { code }));
  }

  const cpts = [
    ['99213', 'Established patient office visit', false, null, null],
    ['99214', 'Established patient office visit, moderate complexity', false, null, null],
    ['99203', 'Office visit, new patient, low complexity (30-44 min)', false, null, null],
    ['80053', 'Comprehensive metabolic panel (CMP)', false, null, null],
    ['85025', 'Complete blood count (CBC) with automated differential', false, null, null],
    ['71020', 'Radiologic examination, chest, 2 views', false, null, null],
    ['70450', 'Computed tomography, head or brain; without contrast', false, null, null],
    ['43239', 'Esophagogastroduodenoscopy (EGD) with biopsy', false, null, null],
    ['29881', 'Knee arthroscopy with meniscectomy', false, null, null],
    ['97110', 'Therapeutic exercise (physiotherapy)', true, 15, 13],
    ['93000', 'Electrocardiogram, routine ECG with at least 12 leads', false, null, null],
  ] as const;
  for (const [code, description, isTimeBased, unitMinutes, minimumMinutes] of cpts) {
    add(seedRow('dict_cpt', `dict_cpt:${code}`, 'GLOBAL', {
      code,
      description,
      active: true,
      is_time_based: isTimeBased,
      time_unit_minutes: unitMinutes,
      time_minimum_minutes: minimumMinutes,
    }, { code }));
  }

  const diagnoses = [
    ['E11.9', 'Type 2 diabetes mellitus without complications'],
    ['I10', 'Essential (primary) hypertension'],
    ['J06.9', 'Acute upper respiratory infection, unspecified'],
    ['M54.5', 'Low back pain'],
    ['K21.9', 'Gastro-esophageal reflux disease without esophagitis'],
    ['R07.9', 'Chest pain, unspecified'],
    ['S83.512A', 'Sprain of anterior cruciate ligament of left knee, initial encounter'],
    ['Z00.00', 'Encounter for general adult medical examination without abnormal findings'],
  ] as const;
  for (const [code, description] of diagnoses) {
    add(seedRow('dict_icd10cm', `dict_icd10cm:${code}`, 'GLOBAL', {
      code, description, active: true,
    }, { code }));
  }

  const denialCodes = [
    ['PR-27', 'Expenses incurred after coverage terminated', 'ELIG', 'Eligibility'],
    ['PR-31', 'Patient cannot be identified as our insured', 'ELIG', 'Eligibility'],
    ['CO-50', 'Non-covered services because not deemed a medical necessity', 'MEDNEC', 'MedicalNecessity'],
    ['CO-252', 'An attachment or other documentation is required to adjudicate this claim', 'DOCS', 'Documentation'],
    ['CO-29', 'Time limit for filing has expired', 'TIMELY', 'TimelyFiling'],
    ['CO-4', 'Procedure code is inconsistent with modifier used or required modifier is missing', 'CODING', 'Coding'],
    ['CO-18', 'Exact duplicate claim or service', 'DUPL', 'Duplicate'],
    ['CO-45', 'Charge exceeds fee schedule or maximum allowable contract fee', 'PRICE', 'Contractual'],
    ['CO-97', 'Benefit for this service is included in another service payment', 'BUNDLE', 'Bundling'],
  ] as const;
  for (const [code, description, family, evidenceCategory] of denialCodes) {
    add(seedRow('denial_code', `denial_code:${code}`, 'GLOBAL', {
      code,
      description,
      root_cause_family: family,
      evidence_category: evidenceCategory,
      fwa_flag: false,
      imported_at: SEED_AT,
    }, { code }, { ignoreColumns: ['imported_at'] }));
  }

  const policies = [
    ['43239', 'EGD Biopsy Preauth Policy', AuthRequirement.REQUIRED, 'POL-GASTRO-01', ['CLINICAL_NOTES', 'REFERRAL_LETTER']],
    ['29881', 'Knee arthroscopy with meniscectomy', AuthRequirement.REQUIRED, 'PA-ORTHO-ARTH', ['Operative plan', 'Previous imaging report']],
    ['70450', 'Head CT Scan Prior Auth Policy', AuthRequirement.REQUIRED, 'POL-RAD-03', ['CLINICAL_NOTES']],
    ['99213', 'Established patient office visit', AuthRequirement.NOT_REQUIRED, 'DHA-OPV-01', []],
    ['99214', 'Established patient office visit, moderate complexity', AuthRequirement.NOT_REQUIRED, 'DHA-OPV-01', []],
  ] as const;
  for (const [serviceCode, serviceLabel, requirement, policyRef, requiredDocs] of policies) {
    add(seedRow('prior_auth_policy', `prior_auth_policy:default:${serviceCode}`, 'GLOBAL', timestamps({
      id: stableUuid(`prior-auth-policy:${serviceCode}`),
      payer: '',
      service_code: serviceCode,
      service_label: serviceLabel,
      requirement,
      required_docs: [...requiredDocs],
      policy_ref: policyRef,
      status: 'ACTIVE',
    }), { payer: '', service_code: serviceCode }, { ignoreColumns: ['id'] }));
  }

  const brvrRules = [
    ['VR-CL-001', 'Claim', 'ProviderID', 'ProviderID must match active licensed DHA facility code'],
    ['VR-CL-002', 'Claim', 'Gross', 'Claim.Gross cannot be less than Net plus PatientShare'],
    ['VR-CL-003', 'Activity', 'Code', 'Activity code must be active in DHA CPT table on DateOfService'],
  ] as const;
  for (const [eclVrId, object, element, rule] of brvrRules) {
    add(seedRow('brvr_rule', `brvr_rule:${eclVrId}`, 'GLOBAL', timestamps({
      id: stableUuid(`brvr:${eclVrId}`),
      ecl_vr_id: eclVrId,
      object,
      element,
      rule,
      transactions: ['Claim.Submission'],
      local: false,
    }), { ecl_vr_id: eclVrId }, { ignoreColumns: ['id'] }));
  }

  const hashService = new ConsultationNoteContentHashService();

  for (const profile of SYNTHETIC_PATIENTS) {
    const scenario = scenarioFor(profile.idx);
    const patientId = makeUuid(UUID_PREFIX.PATIENT, profile.idx);
    const coverageId = makeUuid(UUID_PREFIX.COVERAGE, profile.idx);
    const visitId = makeUuid(UUID_PREFIX.VISIT, profile.idx);
    const checkId = makeUuid(UUID_PREFIX.ELIG_CHECK, profile.idx);
    const emiratesIdHash = hashPhi(profile.emiratesId);
    const memberIdHash = hashPhi(profile.memberId);
    const coverageStatus = profile.status === 'ACTIVE' ? 'ACTIVE' : profile.status === 'EXPIRED' ? 'INACTIVE' : 'UNKNOWN';
    const networkStatus = profile.status === 'EXPIRED'
      ? NetworkStatus.OUT_OF_NETWORK
      : profile.status === 'NOT_FOUND' ? NetworkStatus.UNKNOWN : NetworkStatus.IN_NETWORK;

    add(seedRow('patient', `patient:${scenario.key}`, scenario.key, audited({
      id: patientId,
      tenant_id: TENANT_ID,
      mrn: profile.mrn,
      emirates_id_enc: requiredEncrypted(profile.emiratesId),
      emirates_id_hash: emiratesIdHash,
      full_name_enc: requiredEncrypted(profile.fullName),
      date_of_birth: profile.dob,
      gender: profile.gender,
      nationality: 'AE',
      source: 'RCM_MOCK',
    }), { tenant_id: TENANT_ID, emirates_id_hash: emiratesIdHash }, {
      comparators: {
        emirates_id_enc: encryptedEquals(profile.emiratesId),
        full_name_enc: encryptedEquals(profile.fullName),
      },
    }));

    add(seedRow('coverage', `coverage:${scenario.key}`, scenario.key, audited({
      id: coverageId,
      tenant_id: TENANT_ID,
      payer_id: profile.payerId,
      tpa_id: tpaForPayer(profile.payerId),
      patient_id: patientId,
      member_id_enc: requiredEncrypted(profile.memberId),
      member_id_hash: memberIdHash,
      policy_number_enc: requiredEncrypted(`POL-${profile.memberId}`),
      plan_name: profile.packageName,
      package_name: profile.packageName,
      coverage_type: 'MEDICAL',
      network_status: networkStatus,
      effective_from: profile.effectiveFrom,
      effective_to: profile.effectiveTo,
      deductible_aed: 1500,
      deductible_remaining_aed: profile.idx === 8 ? 0 : 750,
      referral_required: false,
      status: coverageStatus,
    }), { tenant_id: TENANT_ID, payer_id: profile.payerId, member_id_hash: memberIdHash }, {
      comparators: {
        member_id_enc: encryptedEquals(profile.memberId),
        policy_number_enc: encryptedEquals(`POL-${profile.memberId}`),
      },
    }));

    const itemResults: Record<EligibilityCheckType, EligibilityCheckResult> = {
      [EligibilityCheckType.MEMBERSHIP_ACTIVE]: EligibilityCheckResult.PASS,
      [EligibilityCheckType.COVERAGE_VALID_ON_SERVICE_DATE]: EligibilityCheckResult.PASS,
      [EligibilityCheckType.DEMOGRAPHIC_MATCH]: EligibilityCheckResult.PASS,
      [EligibilityCheckType.PROCEDURE_COVERED]: EligibilityCheckResult.PASS,
    };
    if (profile.idx === 5) itemResults[EligibilityCheckType.COVERAGE_VALID_ON_SERVICE_DATE] = EligibilityCheckResult.FAIL;
    if (profile.idx === 6) {
      itemResults[EligibilityCheckType.MEMBERSHIP_ACTIVE] = EligibilityCheckResult.FAIL;
      itemResults[EligibilityCheckType.COVERAGE_VALID_ON_SERVICE_DATE] = EligibilityCheckResult.PENDING;
      itemResults[EligibilityCheckType.DEMOGRAPHIC_MATCH] = EligibilityCheckResult.PENDING;
      itemResults[EligibilityCheckType.PROCEDURE_COVERED] = EligibilityCheckResult.PENDING;
    }
    if (profile.idx === 7 || profile.idx === 9) {
      for (const type of LEGAL_ELIGIBILITY_TYPES) itemResults[type] = EligibilityCheckResult.PENDING;
    }
    if (profile.idx === 8) itemResults[EligibilityCheckType.PROCEDURE_COVERED] = EligibilityCheckResult.FAIL;

    const outcome = profile.idx === 7
      ? EligibilityOutcome.BYPASSED
      : [5, 6, 8].includes(profile.idx) ? EligibilityOutcome.NOT_ELIGIBLE
        : profile.idx === 9 ? EligibilityOutcome.PENDING : EligibilityOutcome.ELIGIBLE;
    const processingStatus = profile.idx === 9
      ? EligibilityProcessingStatus.CHECKING
      : EligibilityProcessingStatus.COMPLETED;
    const visitOutcome = {
      [EligibilityOutcome.ELIGIBLE]: 'Eligible',
      [EligibilityOutcome.NOT_ELIGIBLE]: 'NotEligible',
      [EligibilityOutcome.AMBIGUOUS]: 'Ambiguous',
      [EligibilityOutcome.PENDING]: 'Pending',
      [EligibilityOutcome.BYPASSED]: 'Bypassed',
    }[outcome];
    const requestedAt = at(9, 2);
    const completedAt = processingStatus === EligibilityProcessingStatus.COMPLETED ? at(9, 3) : null;

    add(seedRow('visit', `visit:${scenario.key}`, scenario.key, audited({
      id: visitId,
      tenant_id: TENANT_ID,
      patient_id: patientId,
      facility_id: FACILITY_CODE,
      department: DEPARTMENT,
      department_key: DEPARTMENT_KEY,
      registered_on: SERVICE_DATE,
      requested_cpt_code: scenario.cpt,
      service_description: scenario.serviceDescription,
      benefit_category: 'OUTPATIENT',
      service_context_source: 'RCM_MOCK',
      visit_type: VisitType.SCHEDULED,
      emirates_id_enc: requiredEncrypted(profile.emiratesId),
      emirates_id_hash: emiratesIdHash,
      coverage_id: coverageId,
      checked_in_at: at(9),
      checked_in_by: CLINICIAN_USER_ID,
      eligibility_state: visitOutcome,
      bypass_reason: profile.idx === 7 ? 'Emergency care cannot wait for payer response' : null,
      eligibility_reference: `ELIG-RCM-${profile.idx.toString().padStart(3, '0')}`,
    }), { tenant_id: TENANT_ID, patient_id: patientId, department_key: DEPARTMENT_KEY, registered_on: SERVICE_DATE }, {
      comparators: { emirates_id_enc: encryptedEquals(profile.emiratesId) },
    }));

    const scoreFactors = LEGAL_ELIGIBILITY_TYPES.map((type) => ({
      check: type,
      result: itemResults[type],
      weight: CHECK_WEIGHTS[type],
    }));
    const readinessScore = scoreFactors.reduce((sum, factor) =>
      sum + (factor.result === EligibilityCheckResult.PASS ? factor.weight : 0), 0);

    add(seedRow('eligibility_check', `eligibility_check:${scenario.key}`, scenario.key, audited({
      id: checkId,
      tenant_id: TENANT_ID,
      visit_id: visitId,
      coverage_id: coverageId,
      department: DEPARTMENT,
      outcome,
      status: processingStatus,
      verification_method: profile.idx === 7 ? 'MANUAL_BYPASS' : 'ECLAIMLINK',
      network_status: networkStatus,
      effective_from: profile.effectiveFrom,
      effective_to: profile.effectiveTo,
      deductible_aed: 1500,
      deductible_remaining_aed: profile.idx === 8 ? 0 : 750,
      referral_required: false,
      auth_required: scenario.priorAuth?.requirement === AuthRequirement.REQUIRED,
      uncertain_fields: outcome === EligibilityOutcome.PENDING ? ['payer_response'] : [],
      confidence_score: outcome === EligibilityOutcome.PENDING ? 0 : 0.99,
      missing_information: outcome === EligibilityOutcome.PENDING ? ['payer_response'] : [],
      explanation: `Canonical eligibility outcome for ${scenario.key}`,
      payer_stated_reason: profile.status === 'NOT_FOUND' ? 'Member was not found by payer' : '',
      source: profile.idx === 7 ? 'MANUAL' : 'PAYER_AND_RULES',
      readiness_score: readinessScore,
      score_factors: scoreFactors,
      recommendation: outcome === EligibilityOutcome.ELIGIBLE || outcome === EligibilityOutcome.BYPASSED ? 'PROCEED' : outcome === EligibilityOutcome.PENDING ? 'HOLD' : 'ESCALATE',
      retry_metadata: outcome === EligibilityOutcome.PENDING ? { attempt: 1, backoffSeconds: 60, nextRetryAt: '2026-08-10T09:04:00.000Z', errorCode: null } : {},
      requested_cpt_code: scenario.cpt,
      service_description: scenario.serviceDescription,
      benefit_category: 'OUTPATIENT',
      advisory_context: { scenario: scenario.key },
      fhir_request_projection: {},
      fhir_projection: {},
      idempotency_key: `rcm-mock:${scenario.key}:eligibility:v1`,
      is_current: true,
      requested_at: requestedAt,
      completed_at: completedAt,
    }), { visit_id: visitId, is_current: true }));

    for (const [ordinal, checkType] of LEGAL_ELIGIBILITY_TYPES.entries()) {
      const result = itemResults[checkType];
      const failureReason = result === EligibilityCheckResult.FAIL
        ? `${checkType} failed for ${scenario.key}`
        : result === EligibilityCheckResult.PENDING ? 'Payer response remains pending' : '';
      add(seedRow('eligibility_check_item', `eligibility_check_item:${scenario.key}:${checkType}`, scenario.key, audited({
        id: stableUuid(`eligibility-item:${profile.idx}:${checkType}`),
        tenant_id: TENANT_ID,
        eligibility_check_id: checkId,
        check_type: checkType,
        result,
        detail: `${checkType} evaluated independently`,
        rule_text: `Canonical ${checkType} rule`,
        evidence: { scenario: scenario.key, ordinal },
        failure_reason: failureReason,
      }), { eligibility_check_id: checkId, check_type: checkType }, { ignoreColumns: ['id'] }));
    }

    add(seedRow('eligibility_benefit', `eligibility_benefit:${scenario.key}:OUTPATIENT`, scenario.key, audited({
      id: makeUuid(UUID_PREFIX.BENEFIT, profile.idx),
      tenant_id: TENANT_ID,
      eligibility_check_id: checkId,
      category: 'OUTPATIENT',
      covered: itemResults[EligibilityCheckType.PROCEDURE_COVERED] === EligibilityCheckResult.PASS,
      copay_aed: profile.copayAed,
      coinsurance_pct: 10,
      limit_aed: profile.limitAed,
      remaining_aed: profile.idx === 8 ? 0 : Math.max(profile.limitAed - 1500, 0),
      note: profile.idx === 8 ? 'Annual benefit limit exhausted' : 'Canonical outpatient benefit',
      source_reference: `ELIG-RCM-${profile.idx.toString().padStart(3, '0')}`,
    }), { eligibility_check_id: checkId, category: 'OUTPATIENT' }, { ignoreColumns: ['id'] }));

    if (profile.idx === 7) {
      add(seedRow('eligibility_bypass', `eligibility_bypass:${scenario.key}`, scenario.key, audited({
        id: stableUuid(`eligibility-bypass:${profile.idx}`),
        tenant_id: TENANT_ID,
        visit_id: visitId,
        bypass_check_id: checkId,
        justification: 'Emergency care cannot wait for payer response',
        authorized_by: CLINICIAN_USER_ID,
        bypassed_at: at(9, 4),
        financial_disposition: 'RECONCILE_LATER',
        financial_note: 'Retrospective eligibility review required',
      }), { bypass_check_id: checkId }, { ignoreColumns: ['id'] }));
    }

    if (!scenario.hasClinical) continue;

    const encounterId = makeUuid(UUID_PREFIX.ENCOUNTER, profile.idx);
    const scribeId = makeUuid(UUID_PREFIX.SCRIBE, profile.idx);
    const noteId = makeUuid(UUID_PREFIX.NOTE, profile.idx);
    const orderId = makeUuid(UUID_PREFIX.ORDER, profile.idx);
    const isDraft = profile.idx === 15;
    const isAmbient = profile.idx === 1 || profile.idx === 16;
    const startedAt = at(10);
    const endedAt = profile.idx === 18 ? at(10, 45) : profile.idx === 19 ? at(10, 15) : at(10, 30);
    const measuredMinutes = profile.idx === 18 ? 45 : profile.idx === 19 ? 15 : 30;
    const units = profile.idx === 18 ? 3 : profile.idx === 19 ? 4 : 1;
    const narratives = noteNarratives(profile);
    const gate = evaluateReleaseGate({
      authRequirement: scenario.priorAuth?.requirement ?? AuthRequirement.NOT_REQUIRED,
      authorizationNumber: scenario.priorAuth?.decisionCode ?? null,
      payerDecision: scenario.priorAuth?.payerDecision ?? null,
      requestedReleaseState: scenario.priorAuth?.forceBlock ? ReleaseState.BLOCKED : undefined,
    });

    add(seedRow('encounter', `encounter:${scenario.key}`, scenario.key, audited({
      id: encounterId,
      tenant_id: TENANT_ID,
      patient_id: patientId,
      visit_id: visitId,
      coverage_id: coverageId,
      facility_id: FACILITY_CODE,
      clinician_id: CLINICIAN_USER_ID,
      encounter_type: 'Outpatient',
      start_at: at(10),
      end_at: isDraft ? null : at(11, 30),
      attested_at: isDraft ? null : at(11, 30),
      version: 1,
    }), { visit_id: visitId }));

    if (isAmbient) {
      add(seedRow('scribe_session', `scribe_session:${scenario.key}`, scenario.key, audited({
        id: scribeId,
        tenant_id: TENANT_ID,
        encounter_id: encounterId,
        patient_id: patientId,
        clinician_id: CLINICIAN_USER_ID,
        session_type: ScribeSessionType.OUTPATIENT,
        status: ScribeSessionStatus.COMPLETED,
        audio_bucket_key: `rcm-mock/audio/${scenario.key}.wav`,
        audio_duration_seconds: 480,
        transcript_raw: `Raw ambient transcript for ${profile.fullName}`,
        transcript_cleaned: `Clinically cleaned ambient transcript for ${profile.fullName}`,
        started_at: at(10),
        completed_at: at(10, 30),
      }), { encounter_id: encounterId }));
    }

    const contentHash = isDraft ? null : hashService.hashNoteContent({
      noteId,
      tenantId: TENANT_ID,
      visitId,
      encounterId,
      noteKind: LEGAL_NOTE_KIND,
      sectionNarratives: narratives,
      serviceOrders: [{
        id: orderId,
        code: scenario.cpt,
        startedAt: startedAt.toISOString(),
        endedAt: endedAt.toISOString(),
        measuredMinutes,
        units,
      }],
    });

    add(seedRow('consultation_note', `consultation_note:${scenario.key}`, scenario.key, audited({
      id: noteId,
      tenant_id: TENANT_ID,
      visit_id: visitId,
      encounter_id: encounterId,
      scribe_session_id: isAmbient ? scribeId : null,
      note_kind: LEGAL_NOTE_KIND,
      status: isDraft ? ConsultationNoteStatus.DRAFT : ConsultationNoteStatus.SIGNED,
      signed_at: isDraft ? null : at(11, 30),
      signed_by: isDraft ? null : CLINICIAN_USER_ID,
      signer_licence_id: isDraft ? null : 'DHA-P-0012345',
      content_hash: contentHash,
    }), { visit_id: visitId, encounter_id: encounterId, note_kind: LEGAL_NOTE_KIND }));

    for (const section of LEGAL_NOTE_SECTIONS) {
      add(seedRow('note_section', `note_section:${scenario.key}:${section}`, scenario.key, audited({
        id: stableUuid(`note-section:${profile.idx}:${section}`),
        tenant_id: TENANT_ID,
        note_id: noteId,
        section,
        body_enc: requiredEncrypted(narratives[section]),
        structured: { source: 'RCM_MOCK', section },
        authored_by: CLINICIAN_USER_ID,
        ai_assisted: isAmbient,
      }), { note_id: noteId, section }, {
        ignoreColumns: ['id'],
        comparators: { body_enc: encryptedEquals(narratives[section]) },
      }));
    }

    add(seedRow('service_order', `service_order:${scenario.key}`, scenario.key, audited({
      id: orderId,
      tenant_id: TENANT_ID,
      visit_id: visitId,
      encounter_id: encounterId,
      note_id: noteId,
      code: scenario.cpt,
      description: scenario.serviceDescription,
      ordered_by: CLINICIAN_USER_ID,
      ordered_at: at(10),
      auth_requirement: scenario.priorAuth?.requirement ?? AuthRequirement.NOT_REQUIRED,
      authorization_number: scenario.priorAuth?.decisionCode ?? null,
      release_state: gate.releaseState,
      release_block_code: gate.code,
      release_block_reason: gate.reason,
      release_evaluated_at: at(9, 30),
      is_time_based: scenario.cpt === '97110',
      started_at: startedAt,
      ended_at: endedAt,
      units,
      performed_at: isDraft ? null : endedAt,
    }), { visit_id: visitId, code: scenario.cpt }));

    if (scenario.priorAuth) {
      const authId = makeUuid(UUID_PREFIX.AUTH, profile.idx);
      add(seedRow('authorization_request', `authorization_request:${scenario.key}`, scenario.key, audited({
        id: authId,
        tenant_id: TENANT_ID,
        service_order_id: orderId,
        requirement: scenario.priorAuth.requirement,
        review_status: scenario.priorAuth.reviewStatus,
        submission_status: scenario.priorAuth.submissionStatus,
        payer_decision: scenario.priorAuth.payerDecision,
        decision_code: scenario.priorAuth.decisionCode,
        readiness_score: scenario.priorAuth.payerDecision === PayerDecision.PENDING ? 65 : 100,
        version: 1,
        e_tag: stableUuid(`authorization-etag:${profile.idx}`),
        expires_at: scenario.priorAuth.expiresAt,
        approval_likelihood: scenario.priorAuth.payerDecision === PayerDecision.DENIED ? 20 : 90,
        top_factors: [{ factor: 'canonical-policy', direction: 'supporting' }],
        missing_documents: scenario.priorAuth.payerDecision === PayerDecision.PENDING ? ['ClinicalNote'] : [],
        necessity_narrative: `Medical-necessity summary for ${scenario.key}`,
      }), { service_order_id: orderId }));

      add(seedRow('rule_layer_result', `rule_layer_result:${scenario.key}`, scenario.key, audited({
        id: stableUuid(`rule-layer-result:${profile.idx}`),
        tenant_id: TENANT_ID,
        authorization_request_id: authId,
        layer: RuleLayer.MEDEXA_BUSINESS,
        outcome: scenario.priorAuth.payerDecision === PayerDecision.DENIED ? RuleLayerOutcome.FAIL : RuleLayerOutcome.PASS,
        source_register: 'DHA_CPT_POLICY',
        rule_key: `RCM-MOCK-${scenario.cpt}`,
        version: '1',
        inputs_given: { cpt: scenario.cpt, payerId: profile.payerId },
        reason: `Canonical pre-auth rule result for ${scenario.key}`,
        evaluated_at: at(9, 20),
      }), {
        authorization_request_id: authId,
        layer: RuleLayer.MEDEXA_BUSINESS,
        source_register: 'DHA_CPT_POLICY',
        rule_key: `RCM-MOCK-${scenario.cpt}`,
      }, { ignoreColumns: ['id'] }));

      const documentState = scenario.priorAuth.payerDecision === PayerDecision.APPROVED
        || scenario.priorAuth.requirement === AuthRequirement.NOT_REQUIRED
        ? DocumentState.PROVIDED : DocumentState.MISSING;
      add(seedRow('document_requirement', `document_requirement:${scenario.key}:clinical-note`, scenario.key, audited({
        id: stableUuid(`document-requirement:${profile.idx}:clinical-note`),
        tenant_id: TENANT_ID,
        authorization_request_id: authId,
        label: 'Clinical consultation note',
        kind: PreauthDocumentKind.CLINICAL_NOTE,
        state: documentState,
        note: `Canonical attachment requirement for ${scenario.key}`,
        required_by: { ruleId: `RCM-MOCK-${scenario.cpt}`, source: 'MEDEXA', outcome: documentState },
      }), { authorization_request_id: authId, label: 'Clinical consultation note', kind: PreauthDocumentKind.CLINICAL_NOTE }, { ignoreColumns: ['id'] }));
    }
  }

  appendClaimAndPaymentRows(rows);
  appendExtensionRows(rows);
  validateSeedManifest(rows);
  return rows;
}

export const LEGAL_ELIGIBILITY_TYPES: readonly EligibilityCheckType[] = [
  EligibilityCheckType.MEMBERSHIP_ACTIVE,
  EligibilityCheckType.COVERAGE_VALID_ON_SERVICE_DATE,
  EligibilityCheckType.DEMOGRAPHIC_MATCH,
  EligibilityCheckType.PROCEDURE_COVERED,
] as const;

function appendClaimAndPaymentRows(rows: SeedRow[]): void {
  const add = (row: SeedRow): void => { rows.push(row); };

  for (const profile of SYNTHETIC_PATIENTS.filter(({ idx }) => CLAIM_PATIENTS.has(idx))) {
    const scenario = scenarioFor(profile.idx);
    const encounterId = makeUuid(UUID_PREFIX.ENCOUNTER, profile.idx);
    const noteId = makeUuid(UUID_PREFIX.NOTE, profile.idx);
    const orderId = makeUuid(UUID_PREFIX.ORDER, profile.idx);
    const caseId = makeUuid(UUID_PREFIX.CASE, profile.idx);
    const diagnosisId = makeUuid(UUID_PREFIX.DIAG, profile.idx);
    const serviceLineId = makeUuid(UUID_PREFIX.LINE, profile.idx);
    const claimSubmissionId = makeUuid(UUID_PREFIX.CLAIM, profile.idx);
    const claimId = `CLM-2026-${profile.idx.toString().padStart(4, '0')}`;
    const caseRef = `CASE-2026-${profile.idx.toString().padStart(4, '0')}`;
    const activityId = `ACT-${profile.idx}01`;
    const claimStatus = profile.idx === 26 ? 'Scrubbing' : profile.idx === 27 ? 'Rejected' : 'Acknowledged';
    const caseSubmissionStatus = profile.idx === 26 ? 'NotReady' : profile.idx === 27 ? 'Rejected' : 'Acknowledged';
    const submittedAt = profile.idx === 26 ? null : at(14);
    const acknowledgedAt = profile.idx === 26 ? null : at(14, 5);

    add(seedRow('case', `case:${scenario.key}`, scenario.key, audited({
      id: caseId,
      tenant_id: TENANT_ID,
      case_ref: caseRef,
      payer_id: profile.payerId,
      coverage_id: makeUuid(UUID_PREFIX.COVERAGE, profile.idx),
      visit_id: makeUuid(UUID_PREFIX.VISIT, profile.idx),
      patient_id: makeUuid(UUID_PREFIX.PATIENT, profile.idx),
      encounter_id: encounterId,
      status: 'Approved',
      submission_status: caseSubmissionStatus,
      consultation_note_id: noteId,
      service_summary: scenario.serviceDescription,
      workflow_step: profile.idx === 26 ? 'CLAIM_SCRUBBING' : 'AWAIT_REMITTANCE',
      risk_level: profile.idx === 26 ? 'MEDIUM' : 'LOW',
      readiness_score: profile.idx === 26 ? 75 : 100,
      agent_decision: profile.idx === 26 ? 'HOLD' : 'PROCEED',
      agent_explanation: `Canonical claim scenario for ${scenario.key}`,
      sla_minutes_remaining: 1440,
      near_breach: false,
      shadow_mode: false,
      review_status: 'COMPLETED',
      decision_status: 'APPROVED',
      billing_status: 'ClaimReady',
      payment_status: scenario.hasRemittance && profile.idx !== 29 ? 'REMITTANCE_RECEIVED' : 'PENDING',
      eligibility_reference: `ELIG-RCM-${profile.idx.toString().padStart(3, '0')}`,
    }), { tenant_id: TENANT_ID, case_ref: caseRef }));

    add(seedRow('diagnosis', `diagnosis:${scenario.key}:1`, scenario.key, audited({
      id: diagnosisId,
      tenant_id: TENANT_ID,
      encounter_id: encounterId,
      case_id: caseId,
      code: scenario.diagnosisCode,
      description: scenario.diagnosisCode === 'I10' ? 'Essential (primary) hypertension' : 'Chest pain, unspecified',
      type: 'Principal',
      is_primary: true,
      ordinal: 1,
    }), { case_id: caseId, ordinal: 1 }));

    add(seedRow('service_line', `service_line:${scenario.key}`, scenario.key, audited({
      id: serviceLineId,
      tenant_id: TENANT_ID,
      encounter_id: encounterId,
      case_id: caseId,
      activity_id: activityId,
      code: scenario.cpt,
      code_system: 'CPT',
      description: scenario.serviceDescription,
      quantity: 1,
      net_aed: scenario.financial.netAed,
      clinician_id: CLINICIAN_USER_ID,
      auth_required: scenario.priorAuth?.requirement === AuthRequirement.REQUIRED,
      doc_ready: true,
      prior_authorization_id: scenario.priorAuth?.decisionCode ?? null,
      diagnosis_refs: [scenario.diagnosisCode],
      auth_decision: scenario.priorAuth?.payerDecision ?? PayerDecision.PENDING,
      requested_amount_aed: scenario.financial.netAed,
      approved_amount_aed: scenario.priorAuth?.payerDecision === PayerDecision.DENIED ? null : scenario.financial.netAed,
    }), { case_id: caseId, activity_id: activityId }));

    add(seedRow('claim_submission', `claim_submission:${scenario.key}`, scenario.key, audited({
      id: claimSubmissionId,
      tenant_id: TENANT_ID,
      case_id: caseId,
      claim_id: claimId,
      payer_id: profile.payerId,
      tpa_id: tpaForPayer(profile.payerId),
      gross_aed: scenario.financial.grossAed,
      patient_share_aed: scenario.financial.patientShareAed,
      net_aed: scenario.financial.netAed,
      status: claimStatus,
      scrub_flags: profile.idx === 26 ? 1 : 0,
      disposition_flag: 'PRODUCTION',
      submitted_at: submittedAt,
      acknowledged_at: acknowledgedAt,
    }), { tenant_id: TENANT_ID, claim_id: claimId }));

    if (profile.idx !== 26) {
      const payloadId = makeUuid(UUID_PREFIX.PAYLOAD, profile.idx);
      const xmlS3Key = `s3://medexa-eclaim-outbound/2026/08/${claimId}.xml`;
      add(seedRow('eclaim_payload', `eclaim_payload:${scenario.key}:initial`, scenario.key, audited({
        id: payloadId,
        tenant_id: TENANT_ID,
        claim_submission_id: claimSubmissionId,
        transaction_type: 'Claim.Submission',
        sender_id: FACILITY_CODE,
        receiver_id: profile.payerId,
        payer_id: profile.payerId,
        xml_s3_key: xmlS3Key,
        signature_ref: `SIG-${claimId}`,
        generated_at: at(13, 55),
      }), { claim_submission_id: claimSubmissionId, xml_s3_key: xmlS3Key }, { ignoreColumns: ['id'] }));
    }

    if (profile.idx === 26) {
      add(seedRow('scrub_finding', `scrub_finding:${scenario.key}:VR-CL-002`, scenario.key, {
        id: stableUuid(`scrub-finding:${profile.idx}:VR-CL-002`),
        tenant_id: TENANT_ID,
        claim_submission_id: claimSubmissionId,
        brvr_rule_id: 'VR-CL-002',
        object: 'Claim',
        element: 'Gross',
        message: 'Confirm Gross is not less than Net plus PatientShare',
        severity: 'Warning',
        fix: 'Confirm the patient-share calculation before submission',
        created_at: SEED_AT,
      }, { claim_submission_id: claimSubmissionId, brvr_rule_id: 'VR-CL-002', object: 'Claim', element: 'Gross' }, { ignoreColumns: ['id'] }));
    }

    if (profile.idx === 27) {
      add(seedRow('resubmission', `resubmission:${scenario.key}:correction`, scenario.key, audited({
        id: stableUuid(`resubmission:${profile.idx}:correction`),
        tenant_id: TENANT_ID,
        case_id: caseId,
        claim_submission_id: claimSubmissionId,
        status: 'Submitted',
        corrected_decision: 'Approve',
        notes: 'Corrected secondary diagnosis and resubmitted',
        resubmission_type: 'Correction',
        comment: 'RCM mock corrected submission',
        submitted_at: at(15),
      }), { claim_submission_id: claimSubmissionId, resubmission_type: 'Correction', submitted_at: at(15) }, { ignoreColumns: ['id'] }));
    }
  }

  for (const profile of SYNTHETIC_PATIENTS.filter(({ idx }) => REMITTANCE_PATIENTS.has(idx))) {
    const scenario = scenarioFor(profile.idx);
    const remitId = makeUuid(UUID_PREFIX.REMIT, profile.idx);
    const claimSubmissionId = makeUuid(UUID_PREFIX.CLAIM, profile.idx);
    const paymentReference = `ERA-2026-${profile.idx.toString().padStart(4, '0')}`;
    const remit = remitFor(profile.idx, scenario.financial.netAed);
    const pending = profile.idx === 29;
    const lines = pending ? {} : {
      [`ACT-${profile.idx}01`]: {
        billed: scenario.financial.netAed,
        paid: remit.paidAed,
        variance: remit.varianceAed,
        adjustmentReason: remit.adjustmentReason,
        denialCode: remit.denialCode,
        code: scenario.cpt,
      },
    };

    add(seedRow('remittance', `remittance:${scenario.key}`, scenario.key, audited({
      id: remitId,
      tenant_id: TENANT_ID,
      claim_submission_id: claimSubmissionId,
      payment_reference: paymentReference,
      transaction_reference: `TXREF-${profile.idx}09`,
      id_payer: profile.payerId,
      date_settlement: '2026-08-18',
      xml_s3_key: `s3://medexa-remit-inbound/2026/08/${paymentReference}.xml`,
      received_at: new Date('2026-08-18T08:00:00.000Z'),
      parse_status: pending ? 'PENDING' : 'PARSED',
      era_meta: {
        batchId: `BATCH-ERA-${profile.idx}`,
        payerCode: profile.payerId,
        checkNumber: `CHK-${100000 + profile.idx}`,
        totalPaidAed: pending ? 0 : remit.paidAed,
        linesCount: pending ? 0 : 1,
        parseErrors: [],
        lines,
      },
    }), { tenant_id: TENANT_ID, payment_reference: paymentReference, claim_submission_id: claimSubmissionId }));

    // PAT-029 intentionally has only the PENDING remittance header.
    if (pending) continue;

    const remitLineId = makeUuid(UUID_PREFIX.REMIT_LINE, profile.idx);
    add(seedRow('remit_line', `remit_line:${scenario.key}`, scenario.key, {
      id: remitLineId,
      tenant_id: TENANT_ID,
      remittance_id: remitId,
      activity_id: `ACT-${profile.idx}01`,
      code: scenario.cpt,
      net_aed: scenario.financial.netAed,
      payment_amount_aed: remit.paidAed,
      variance_aed: remit.varianceAed,
      denial_code: remit.denialCode,
      status: remit.status,
      service_line_id: makeUuid(UUID_PREFIX.LINE, profile.idx),
      adjustment_reason: remit.adjustmentReason,
      created_at: SEED_AT,
    }, { remittance_id: remitId, activity_id: `ACT-${profile.idx}01` }));
  }

  const denialConfigurations: Record<number, {
    code: string;
    rootCause: string;
    status: string;
    appealStatus: string;
    appealDraft: string | null;
    outcome: string | null;
    recoveredAed: number | null;
  }> = {
    20: { code: 'PR-27', rootCause: 'ELIGIBILITY', status: 'APPEAL_DRAFTED', appealStatus: 'DRAFT', appealDraft: 'Appeal against PR-27 with continuous-eligibility evidence.', outcome: null, recoveredAed: null },
    21: { code: 'CO-50', rootCause: 'MEDICAL_NECESSITY', status: 'RESOLVED', appealStatus: 'OVERTURNED', appealDraft: 'Medical-necessity appeal supported by operative and pathology findings.', outcome: 'OVERTURNED', recoveredAed: 2200 },
    22: { code: 'CO-252', rootCause: 'DOCUMENTATION', status: 'CLOSED', appealStatus: 'UPHELD', appealDraft: 'Documentation appeal with signed diagnostic records.', outcome: 'UPHELD', recoveredAed: 0 },
    23: { code: 'CO-29', rootCause: 'TIMELY_FILING', status: 'APPEAL_DRAFTED', appealStatus: 'DRAFT', appealDraft: 'Timely-filing exception request with dispatch tracking evidence.', outcome: null, recoveredAed: null },
    24: { code: 'CO-4', rootCause: 'CODING_MODIFIER', status: 'APPEAL_DRAFTED', appealStatus: 'DRAFT', appealDraft: 'Coding reconsideration supporting modifier use.', outcome: null, recoveredAed: null },
    25: { code: 'CO-18', rootCause: 'DUPLICATE_CLAIM', status: 'APPEAL_DRAFTED', appealStatus: 'DRAFT', appealDraft: 'Duplicate rebuttal with distinct-service timestamps.', outcome: null, recoveredAed: null },
    30: { code: 'CO-252', rootCause: 'DOCUMENTATION', status: 'IDENTIFIED', appealStatus: 'DRAFT', appealDraft: null, outcome: null, recoveredAed: null },
  };

  for (const [idxText, config] of Object.entries(denialConfigurations)) {
    const idx = Number(idxText);
    const profile = SYNTHETIC_PATIENTS.find((candidate) => candidate.idx === idx);
    if (!profile) throw new Error(`Missing patient profile ${idx}`);
    const scenario = scenarioFor(idx);
    const denialId = makeUuid(UUID_PREFIX.DENIAL, idx);
    const claimId = `CLM-2026-${idx.toString().padStart(4, '0')}`;
    const citation = `Synthetic payer reconsideration policy: ${config.code} (fixture only)`;
    const draft = config.appealDraft === null ? null : {
      intro: config.appealDraft,
      closing: 'Please review the synthetic supporting record and reconsider this denial.',
      rebuttals: [{ point: config.rootCause, evidence: 'Clinical Documentation', onFile: true }],
      citations: [citation],
      citation, // Current AppealsAgent consumer uses the singular spelling.
      missingEvidence: idx === 23 ? ['Payer acknowledgement of original dispatch'] : [],
    };
    const urgency = idx === 23 ? 90 : 45;
    const value = Math.min(100, scenario.financial.netAed / 100);
    const winnability = idx === 22 ? 20 : idx === 23 ? 40 : 85;

    add(seedRow('denial_case', `denial_case:${scenario.key}`, scenario.key, audited({
      id: denialId,
      tenant_id: TENANT_ID,
      case_id: makeUuid(UUID_PREFIX.CASE, idx),
      claim_id: claimId,
      payer_id: profile.payerId,
      denial_code: config.code,
      root_cause: config.rootCause,
      amount_aed: scenario.financial.netAed,
      status: config.status,
      // AppealsAgent serializes the denial copy; migrations still define it as TEXT.
      appeal_draft: draft === null ? null : JSON.stringify(draft),
      winnability_score: idx === 30 ? null : 85,
      priority_rank: idx === 30 ? null : 90,
      outcome_status: config.outcome,
      outcome_amount: config.recoveredAed,
    }), { tenant_id: TENANT_ID, claim_id: claimId, denial_code: config.code }, {
      comparators: { appeal_draft: (actual) => {
        if (draft === null) return actual === null;
        try {
          return valuesEqual(typeof actual === 'string' ? JSON.parse(actual) : actual, draft);
        } catch { return false; }
      } },
    }));

    // PAT-030 is intentionally pre-appeal: no evidence and no appeal row.
    if (idx === 30) continue;

    add(seedRow('evidence_item', `evidence_item:${scenario.key}:clinical-chart`, scenario.key, audited({
      id: makeUuid(UUID_PREFIX.EVIDENCE, idx),
      tenant_id: TENANT_ID,
      denial_case_id: denialId,
      evidence_type: 'CLINICAL_CHART',
      source_type: 'EHR_NOTE',
      citation: 'Operative findings and relevant clinical documentation',
      relevance_score: 95,
      extracted_at: at(15, 5),
    }), { denial_case_id: denialId, evidence_type: 'CLINICAL_CHART', source_type: 'EHR_NOTE' }));

    add(seedRow('appeal', `appeal:${scenario.key}`, scenario.key, audited({
      id: makeUuid(UUID_PREFIX.APPEAL, idx),
      tenant_id: TENANT_ID,
      denial_case_id: denialId,
      status: config.appealStatus,
      drafted_by: 'AGENT',
      evidence: ['Operative Note', 'Clinical Documentation'],
      appeal_draft: draft,
      regulatory_citation: citation,
      urgency_score: urgency,
      value_score: value,
      winnability_score: winnability,
      priority_score: Number((urgency * 0.5 + value * 0.3 + winnability * 0.2).toFixed(2)),
      submitted_at: config.outcome ? new Date('2026-08-12T09:00:00.000Z') : null,
      outcome_at: config.outcome ? new Date('2026-08-17T09:00:00.000Z') : null,
      outcome_status: config.outcome,
      recovered_aed: config.recoveredAed,
    }), { denial_case_id: denialId }));
  }

  for (const profile of SYNTHETIC_PATIENTS.filter(({ idx }) => RECONCILIATION_PATIENTS.has(idx))) {
    const scenario = scenarioFor(profile.idx);
    const remit = remitFor(profile.idx, scenario.financial.netAed);
    const reconId = makeUuid(UUID_PREFIX.RECON, profile.idx);
    const status = profile.idx === 4 ? 'VARIANCE' : 'CLOSED';
    const investigationStatus = profile.idx === 4 ? 'IN_PROGRESS' : 'NONE';

    add(seedRow('reconciliation', `reconciliation:${scenario.key}`, scenario.key, audited({
      id: reconId,
      tenant_id: TENANT_ID,
      case_id: makeUuid(UUID_PREFIX.CASE, profile.idx),
      claim_id: `CLM-2026-${profile.idx.toString().padStart(4, '0')}`,
      payer_id: profile.payerId,
      billed_aed: scenario.financial.netAed,
      paid_aed: remit.paidAed,
      variance_aed: remit.varianceAed,
      status,
      posted_at: new Date('2026-08-18T09:00:00.000Z'),
      remittance_id: makeUuid(UUID_PREFIX.REMIT, profile.idx),
      investigation_status: investigationStatus,
    }), { tenant_id: TENANT_ID, claim_id: `CLM-2026-${profile.idx.toString().padStart(4, '0')}` }));

    if (profile.idx === 4 || profile.idx === 28) {
      add(seedRow('variance', `variance:${scenario.key}`, scenario.key, audited({
        id: makeUuid(UUID_PREFIX.VARIANCE, profile.idx),
        tenant_id: TENANT_ID,
        reconciliation_id: reconId,
        remit_line_id: makeUuid(UUID_PREFIX.REMIT_LINE, profile.idx),
        service_line_id: makeUuid(UUID_PREFIX.LINE, profile.idx),
        amount_aed: Math.abs(remit.varianceAed),
        reason_code: profile.idx === 4 ? 'UNDERPAYMENT' : 'CONTRACTUAL_DISCOUNT',
        reason: profile.idx === 4
          ? 'Payer applied a non-contracted fee reduction'
          : 'Small contractual adjustment written off under tolerance policy',
        status: profile.idx === 4 ? 'UNDER_REVIEW' : 'WRITTEN_OFF',
        owner_id: profile.idx === 4 ? REVIEWER_USER_ID : null,
        resolved_aed: profile.idx === 28 ? 50 : null,
        resolved_at: profile.idx === 28 ? new Date('2026-08-18T10:00:00.000Z') : null,
        routed_to_appeal: false,
      }), { reconciliation_id: reconId, service_line_id: makeUuid(UUID_PREFIX.LINE, profile.idx), reason_code: profile.idx === 4 ? 'UNDERPAYMENT' : 'CONTRACTUAL_DISCOUNT' }));
    }

    if (profile.idx === 4) {
      add(seedRow('recon_exception', `recon_exception:${scenario.key}:payment-mismatch`, scenario.key, timestamps({
        id: stableUuid(`recon-exception:${profile.idx}:payment-mismatch`),
        tenant_id: TENANT_ID,
        reconciliation_id: reconId,
        kind: 'PAYMENT_MISMATCH',
        activity_id: `ACT-${profile.idx}01`,
        service_line_id: makeUuid(UUID_PREFIX.LINE, profile.idx),
        remit_line_id: makeUuid(UUID_PREFIX.REMIT_LINE, profile.idx),
        status: 'OPEN',
      }), { reconciliation_id: reconId, kind: 'PAYMENT_MISMATCH', activity_id: `ACT-${profile.idx}01` }, { ignoreColumns: ['id'] }));
    }
  }
}

function appendExtensionRows(rows: SeedRow[]): void {
  const add = (table: string, label: string, scenario: string, values: Record<string, SeedValue>, identity: SeedIdentity) =>
    rows.push(seedRow(table, `${table}:${label}`, scenario, values, identity));
  const id = (label: string) => stableUuid(`extension:${label}`);
  // PAT-024 is the existing coding-modifier denial. The report stays DRAFT;
  // no filing or external regulatory action is represented as having occurred.
  const caseId = makeUuid(UUID_PREFIX.CASE, 24);
  const reportRef = 'RCM-MOCK-HICAL-024';
  add('recovery_case', 'PAT-024', 'PAT-024', audited({
    id: id('recovery'), tenant_id: TENANT_ID, case_id: caseId,
    reason: RecoveryReason.CODING_ERROR, status: 'FLAGGED', amount_aed: 100,
    fwa_flag: true, hical_required: true, subrogation_target: null,
  }), { tenant_id: TENANT_ID, case_id: caseId, reason: RecoveryReason.CODING_ERROR });
  add('hical_report', 'PAT-024', 'PAT-024', audited({
    id: id('hical'), tenant_id: TENANT_ID, recovery_case_id: id('recovery'),
    denial_case_id: makeUuid(UUID_PREFIX.DENIAL, 24), report_ref: reportRef,
    submitted_to: 'DHIC', law_reference: 'Law 11/2013', status: 'DRAFT', filed_at: null,
  }), { tenant_id: TENANT_ID, report_ref: reportRef });
  // ComplaintCase has no HICAL FK: shared case + explicit report reference in detail.
  add('complaint_case', 'PAT-024', 'PAT-024', audited({
    id: id('complaint'), tenant_id: TENANT_ID, case_id: caseId,
    category: ComplaintCategory.DOCUMENTATION_ACCURACY,
    detail: `Synthetic patient grievance about a coding-error clawback and suspected waste. Related recovery ${id('recovery')}; HICAL draft ${reportRef}.\n\n[ESCALATION REASON]: Internal coding review disputed; formal DHIC grievance requested.`,
    status: 'ESCALATED_TO_GRIEVANCE', intake_source: ComplaintIntakeSource.MANUAL,
    deadline_at: new Date('2026-09-09T08:00:00.000Z'),
  }), { tenant_id: TENANT_ID, case_id: caseId, category: ComplaintCategory.DOCUMENTATION_ACCURACY });

  for (const idx of [1, 16]) {
    const scenario = `PAT-${idx.toString().padStart(3, '0')}`;
    const session = oneRow(rows, scenario, 'scribe_session');
    const note = oneRow(rows, scenario, 'consultation_note');
    const runId = id(`agent-run:${idx}`);
    const logId = id(`model-log:${idx}`);
    const invocationId = id(`ai-invocation:${idx}`);
    const metadata = { synthetic: true, externalCallMade: false, scribeSessionId: session.values.id,
      consultationNoteId: note.values.id, modelInvocationId: logId };
    add('agent_run', scenario, scenario, audited({
      id: runId, tenant_id: TENANT_ID, visit_id: note.values.visit_id,
      agent: 'ambient_scribe', mode: 'Shadow', status: 'Succeeded',
      started_at: at(10, 30), completed_at: at(10, 31), model_provider: 'mock',
      execution_metadata: metadata,
    }), { tenant_id: TENANT_ID, visit_id: note.values.visit_id, agent: 'ambient_scribe' });
    add('model_invocation_log', scenario, scenario, {
      id: logId, tenant_id: TENANT_ID, agent: 'ambient_scribe', model: 'claude-sonnet-synthetic',
      prompt_version: 'rcm-mock-v1', input_tokens: 0, output_tokens: 0,
      cached: false, latency_ms: 0, tokenized: true, guardrail_action: 'STUB',
      request_ref: session.values.id, created_at: at(10, 30),
    }, { tenant_id: TENANT_ID, agent: 'ambient_scribe', request_ref: session.values.id });
    add('ai_invocation', scenario, scenario, audited({
      id: invocationId, tenant_id: TENANT_ID, agent_run_id: runId, visit_id: note.values.visit_id,
      task: 'soap_generation', provider: 'mock', model_identifier: 'claude-sonnet-synthetic',
      prompt_version: 'rcm-mock-v1', status: 'SUCCEEDED', started_at: at(10, 30),
      completed_at: at(10, 31), latency_ms: 0, input_tokens: 0, output_tokens: 0,
      guardrail_status: 'STUB', request_id: `rcm-mock-${idx}`, correlation_id: session.values.id,
      metadata,
    }), { tenant_id: TENANT_ID, agent_run_id: runId, task: 'soap_generation' });
    for (const [resourceType, resourceId] of [['consultation_note', note.values.id], ['scribe_session', session.values.id]]) {
      add('provenance', `${scenario}:${resourceType}`, scenario, {
        id: id(`provenance:${idx}:${resourceType}`), tenant_id: TENANT_ID,
        resource_type: resourceType, resource_id: resourceId, source: 'RCM_MOCK',
        agent: 'ambient_scribe', model_invocation_id: logId, rule_ids: [], created_at: at(10, 31),
      }, { tenant_id: TENANT_ID, resource_type: resourceType, resource_id: resourceId, source: 'RCM_MOCK' });
    }
  }

  // Existing signed notes have no case_id and cannot be updated. Use a new
  // case-linked signed record on a distinct visit/encounter for WP-175.
  const scenario = 'PAT-001-WP175';
  const visitId = id('query-visit');
  const encounterId = id('query-encounter');
  const noteId = id('query-parent');
  const queryId = id('query');
  const addendumId = id('addendum');
  const originalVisit = oneRow(rows, 'PAT-001', 'visit');
  const visit = seedRow('visit', `visit:${scenario}`, scenario, {
    ...originalVisit.values, id: visitId, department_key: 'RCM-MOCK-WP175',
    eligibility_reference: 'ELIG-RCM-WP175',
  }, { tenant_id: TENANT_ID, patient_id: originalVisit.values.patient_id,
    department_key: 'RCM-MOCK-WP175', registered_on: SERVICE_DATE }, { comparators: originalVisit.comparators });
  rows.push(visit);
  const checkId = id('query-eligibility');
  add('eligibility_check', scenario, scenario, {
    ...oneRow(rows, 'PAT-001', 'eligibility_check').values, id: checkId, visit_id: visitId,
    idempotency_key: 'rcm-mock:WP175:eligibility:v1', advisory_context: { scenario },
  }, { visit_id: visitId, is_current: true });
  for (const item of rowsForScenario(rows, 'PAT-001', 'eligibility_check_item')) {
    add('eligibility_check_item', `${scenario}:${item.values.check_type}`, scenario, {
      ...item.values, id: id(`query-eligibility:${item.values.check_type}`), eligibility_check_id: checkId,
      evidence: { scenario, check: item.values.check_type },
    }, { eligibility_check_id: checkId, check_type: item.values.check_type });
  }
  add('eligibility_benefit', scenario, scenario, {
    ...oneRow(rows, 'PAT-001', 'eligibility_benefit').values, id: id('query-benefit'),
    eligibility_check_id: checkId, source_reference: 'ELIG-RCM-WP175',
  }, { eligibility_check_id: checkId, category: 'OUTPATIENT' });
  add('encounter', scenario, scenario, { ...oneRow(rows, 'PAT-001', 'encounter').values,
    id: encounterId, visit_id: visitId,
  }, { visit_id: visitId });
  const narratives = noteNarratives(SYNTHETIC_PATIENTS[0]);
  const contentHash = new ConsultationNoteContentHashService().hashNoteContent({
    noteId, tenantId: TENANT_ID, visitId, encounterId, noteKind: LEGAL_NOTE_KIND,
    sectionNarratives: narratives, serviceOrders: [],
  });
  add('consultation_note', scenario, scenario, {
    ...oneRow(rows, 'PAT-001', 'consultation_note').values, id: noteId,
    visit_id: visitId, encounter_id: encounterId, case_id: makeUuid(UUID_PREFIX.CASE, 1),
    scribe_session_id: null, content_hash: contentHash,
  }, { visit_id: visitId, encounter_id: encounterId, note_kind: LEGAL_NOTE_KIND });
  for (const section of LEGAL_NOTE_SECTIONS) {
    rows.push(seedRow('note_section', `note_section:${scenario}:${section}`, scenario, audited({
      id: id(`query-section:${section}`), tenant_id: TENANT_ID, note_id: noteId,
      section, body_enc: requiredEncrypted(narratives[section]), structured: { source: 'RCM_MOCK', section },
      authored_by: CLINICIAN_USER_ID, ai_assisted: false,
    }), { note_id: noteId, section }, { comparators: { body_enc: encryptedEquals(narratives[section]) } }));
  }
  add('consultation_note', `${scenario}:addendum`, scenario, audited({
    id: addendumId, tenant_id: TENANT_ID, visit_id: visitId, encounter_id: encounterId,
    parent_note_id: noteId, case_id: null, note_kind: ADDENDUM_NOTE_KIND, status: ADDENDUM_NOTE_STATUS,
    signed_at: null, signed_by: null, signer_licence_id: null, content_hash: null,
  }), { tenant_id: TENANT_ID, parent_note_id: noteId, note_kind: ADDENDUM_NOTE_KIND });
  const clarification = 'Synthetic clinician clarification: the documented symptoms are bilateral; no unilateral diagnosis is intended.';
  rows.push(seedRow('note_section', `note_section:${scenario}:clarification`, scenario, audited({
    id: id('clarification'), tenant_id: TENANT_ID, note_id: addendumId, section: ADDENDUM_SECTION,
    body_enc: requiredEncrypted(clarification), structured: { source: 'clinician', queryId },
    authored_by: CLINICIAN_USER_ID, ai_assisted: false,
  }), { note_id: addendumId, section: ADDENDUM_SECTION }, { comparators: { body_enc: encryptedEquals(clarification) } }));
  add('documentation_query', scenario, scenario, audited({
    id: queryId, tenant_id: TENANT_ID, case_id: makeUuid(UUID_PREFIX.CASE, 1), note_id: noteId,
    reason: DOCUMENTATION_QUERY_REASONS[4], question: 'Please clarify laterality for the documented symptoms.',
    status: QueryStatus.Closed, raised_by: REVIEWER_USER_ID, raised_at: at(12),
    response_note_id: addendumId, responded_at: at(13), closed_at: at(14),
  }), { tenant_id: TENANT_ID, note_id: noteId, reason: DOCUMENTATION_QUERY_REASONS[4] });
}

function rowsForScenario(manifest: readonly SeedRow[], scenario: string, table: string): SeedRow[] {
  return manifest.filter((row) => row.scenario === scenario && row.table === table);
}

function oneRow(manifest: readonly SeedRow[], scenario: string, table: string): SeedRow {
  const rows = rowsForScenario(manifest, scenario, table);
  if (rows.length !== 1) throw new Error(`${scenario} must have exactly one ${table}; found ${rows.length}`);
  return rows[0];
}

function validateSeedRows(manifest: readonly SeedRow[]): void {
  const keys = new Set<string>();
  const deterministicIds = new Set<string>();
  for (const row of manifest) {
    if (keys.has(row.key)) throw new Error(`Duplicate manifest key: ${row.key}`);
    keys.add(row.key);
    if ('measured_minutes' in row.values) {
      throw new Error(`${row.key} attempts to write generated service_order.measured_minutes`);
    }
    const id = row.values.id;
    if (typeof id === 'string') {
      const scoped = `${row.table}:${id}`;
      if (deterministicIds.has(scoped)) throw new Error(`Duplicate deterministic identity: ${scoped}`);
      deterministicIds.add(scoped);
    }
  }
}

export function validateSeedManifest(manifest: readonly SeedRow[]): void {
  validateSeedRows(manifest);
  validateExtensionRows(manifest);

  for (const profile of SYNTHETIC_PATIENTS) {
    const scenario = `PAT-${profile.idx.toString().padStart(3, '0')}`;
    const eligibility = rowsForScenario(manifest, scenario, 'eligibility_check_item');
    const types = eligibility.map((row) => row.values.check_type);
    if (eligibility.length !== LEGAL_ELIGIBILITY_TYPES.length
      || !LEGAL_ELIGIBILITY_TYPES.every((type) => types.includes(type))) {
      throw new Error(`${scenario} does not have the four canonical eligibility checks`);
    }
    if (profile.idx === 9 && eligibility.some((row) => row.values.result !== EligibilityCheckResult.PENDING)) {
      throw new Error('PAT-009 PENDING eligibility contains a non-PENDING result');
    }
    if (CLINICAL_PATIENTS.has(profile.idx)) {
      const note = oneRow(manifest, scenario, 'consultation_note');
      const sections = rowsForScenario(manifest, scenario, 'note_section');
      if (sections.length !== LEGAL_NOTE_SECTIONS.length
        || !LEGAL_NOTE_SECTIONS.every((section) => sections.some((row) => row.values.section === section))) {
        throw new Error(`${scenario} does not have all five canonical consultation-note sections`);
      }
      if (profile.idx === 15) {
        if (note.values.status !== ConsultationNoteStatus.DRAFT || note.values.signed_at !== null) {
          throw new Error('PAT-015 must remain an unsigned draft note');
        }
      } else if (note.values.status !== ConsultationNoteStatus.SIGNED || !note.values.content_hash) {
        throw new Error(`${scenario} signed note does not satisfy the canonical signature payload`);
      }
    }
  }

  for (const idx of PRIOR_AUTH_PATIENTS) {
    const scenario = `PAT-${idx.toString().padStart(3, '0')}`;
    const order = oneRow(manifest, scenario, 'service_order');
    const authorization = oneRow(manifest, scenario, 'authorization_request');
    if (order.values.authorization_number !== authorization.values.decision_code) {
      throw new Error(`${scenario} service-order authorization does not match its PA decision code`);
    }
  }

  for (const idx of REMITTANCE_PATIENTS) {
    const scenario = `PAT-${idx.toString().padStart(3, '0')}`;
    const remitLines = rowsForScenario(manifest, scenario, 'remit_line');
    if (idx === 29) {
      const remittance = oneRow(manifest, scenario, 'remittance');
      if (remittance.values.parse_status !== 'PENDING' || remitLines.length !== 0) {
        throw new Error('PAT-029 must have a PENDING remittance and no remit_line');
      }
      continue;
    }
    const serviceLine = oneRow(manifest, scenario, 'service_line');
    const remitLine = oneRow(manifest, scenario, 'remit_line');
    if (remitLine.values.code !== serviceLine.values.code) {
      throw new Error(`${scenario} remit CPT does not match its service-line CPT`);
    }
  }

  const pat30Denial = oneRow(manifest, 'PAT-030', 'denial_case');
  if (pat30Denial.values.denial_code !== 'CO-252'
    || pat30Denial.values.root_cause !== 'DOCUMENTATION'
    || pat30Denial.values.status !== 'IDENTIFIED'
    || pat30Denial.values.appeal_draft !== null
    || rowsForScenario(manifest, 'PAT-030', 'appeal').length !== 0
    || rowsForScenario(manifest, 'PAT-030', 'evidence_item').length !== 0) {
    throw new Error('PAT-030 must be an identified CO-252 documentation denial with no appeal or evidence');
  }

  for (const table of ['document_requirement', 'scrub_finding', 'resubmission', 'recon_exception']) {
    for (const row of manifest.filter((candidate) => candidate.table === table)) {
      if (typeof row.values.id !== 'string') throw new Error(`${row.key} lacks a deterministic id`);
      if (row.identities.length < 2) throw new Error(`${row.key} lacks a stable natural identity`);
    }
  }
}

export const EXTENSION_TABLE_COUNTS = {
  recovery_case: 1, hical_report: 1, complaint_case: 1, agent_run: 2,
  model_invocation_log: 2, ai_invocation: 2, provenance: 4, documentation_query: 1,
} as const;

function validateExtensionRows(manifest: readonly SeedRow[]): void {
  const require = (condition: unknown, message: string) => {
    if (!condition) throw new Error(`Extension invariant: ${message}`);
  };
  const byId = (table: string, id: SeedValue) => {
    const row = manifest.find((candidate) => candidate.table === table && candidate.values.id === id);
    require(row && row.values.tenant_id === TENANT_ID, `${table} tenant/link ${String(id)}`);
    return row!;
  };
  for (const [table, count] of Object.entries(EXTENSION_TABLE_COUNTS)) {
    const rows = manifest.filter((row) => row.table === table);
    require(rows.length === count, `${table} count`);
    for (const row of rows) require(row.values.tenant_id === TENANT_ID && row.identities.length >= 2, `${table} identity/tenant`);
  }
  for (const appeal of manifest.filter((row) => row.table === 'appeal')) {
    const draft = appeal.values.appeal_draft as Record<string, unknown>;
    require(draft && typeof draft.intro === 'string' && typeof draft.closing === 'string'
      && Array.isArray(draft.rebuttals) && draft.rebuttals.length > 0
      && draft.rebuttals.every((r) => typeof r.point === 'string' && typeof r.evidence === 'string' && typeof r.onFile === 'boolean')
      && Array.isArray(draft.citations) && draft.citations.length > 0 && draft.citations.every((c) => typeof c === 'string')
      && Array.isArray(draft.missingEvidence) && draft.missingEvidence.every((e) => typeof e === 'string'), 'appeal draft shape');
    const denial = byId('denial_case', appeal.values.denial_case_id);
    require(valuesEqual(JSON.parse(String(denial.values.appeal_draft)), draft), 'denial draft matches appeal');
    for (const field of ['urgency_score', 'value_score', 'winnability_score', 'priority_score']) {
      require(typeof appeal.values[field] === 'number' && Number(appeal.values[field]) >= 0 && Number(appeal.values[field]) <= 100, `appeal ${field}`);
    }
    const expectedPriority = Number((Number(appeal.values.urgency_score) * .5 + Number(appeal.values.value_score) * .3 + Number(appeal.values.winnability_score) * .2).toFixed(2));
    require(appeal.values.priority_score === expectedPriority && appeal.values.regulatory_citation === draft.citation, 'appeal priority/citation');
    require(appeal.values.outcome_status
      ? appeal.values.submitted_at instanceof Date && appeal.values.outcome_at instanceof Date && appeal.values.outcome_at > appeal.values.submitted_at
      : appeal.values.submitted_at === null && appeal.values.outcome_at === null, 'appeal timeline');
  }
  const recovery = oneRow(manifest, 'PAT-024', 'recovery_case');
  const report = oneRow(manifest, 'PAT-024', 'hical_report');
  const complaint = oneRow(manifest, 'PAT-024', 'complaint_case');
  const denial = byId('denial_case', report.values.denial_case_id);
  byId('case', recovery.values.case_id);
  require(report.values.recovery_case_id === recovery.values.id && denial.values.case_id === recovery.values.case_id
    && complaint.values.case_id === recovery.values.case_id && recovery.values.fwa_flag === true && recovery.values.hical_required === true
    && String(complaint.values.detail).includes(String(report.values.report_ref))
    && String(complaint.values.detail).includes(String(recovery.values.id)), 'regulatory chain');
  for (const invocation of manifest.filter((row) => row.table === 'ai_invocation')) {
    const metadata = invocation.values.metadata as Record<string, SeedValue>;
    const session = byId('scribe_session', metadata.scribeSessionId);
    const note = byId('consultation_note', metadata.consultationNoteId);
    const run = byId('agent_run', invocation.values.agent_run_id);
    const log = byId('model_invocation_log', metadata.modelInvocationId);
    require(note.values.scribe_session_id === session.values.id && note.values.visit_id === invocation.values.visit_id
      && run.values.visit_id === note.values.visit_id && log.values.request_ref === session.values.id
      && metadata.synthetic === true && metadata.externalCallMade === false, 'AI linkage');
    for (const [type, resourceId] of [['consultation_note', note.values.id], ['scribe_session', session.values.id]]) {
      require(manifest.filter((r) => r.table === 'provenance' && r.values.resource_type === type
        && r.values.resource_id === resourceId && r.values.model_invocation_id === log.values.id).length === 1, 'provenance linkage');
    }
  }
  const query = oneRow(manifest, 'PAT-001-WP175', 'documentation_query');
  const parent = byId('consultation_note', query.values.note_id);
  const addendum = byId('consultation_note', query.values.response_note_id);
  require(query.values.status === QueryStatus.Closed && DOCUMENTATION_QUERY_REASONS.includes(query.values.reason as typeof DOCUMENTATION_QUERY_REASONS[number])
    && parent.values.case_id === query.values.case_id && parent.values.status === ConsultationNoteStatus.SIGNED
    && parent.values.note_kind === LEGAL_NOTE_KIND && addendum.values.parent_note_id === parent.values.id
    && addendum.values.note_kind === ADDENDUM_NOTE_KIND && addendum.values.status === ADDENDUM_NOTE_STATUS
    && addendum.values.visit_id === parent.values.visit_id && addendum.values.encounter_id === parent.values.encounter_id
    && addendum.values.content_hash === null && addendum.values.signed_at === null, 'documentation query/addendum linkage');
  require(query.values.raised_at instanceof Date && query.values.responded_at instanceof Date && query.values.closed_at instanceof Date
    && query.values.raised_at < query.values.responded_at && query.values.responded_at < query.values.closed_at, 'query chronology');
  for (const visit of manifest.filter((r) => r.table === 'visit')) {
    const checks = manifest.filter((r) => r.table === 'eligibility_check' && r.values.visit_id === visit.values.id);
    require(checks.length === 1, 'visit eligibility check');
    const items = manifest.filter((r) => r.table === 'eligibility_check_item' && r.values.eligibility_check_id === checks[0].values.id);
    require(items.length === 4 && LEGAL_ELIGIBILITY_TYPES.every((type) => items.filter((r) => r.values.check_type === type).length === 1), 'four canonical eligibility checks');
  }
  for (const note of manifest.filter((r) => r.table === 'consultation_note')) {
    const sections = manifest.filter((r) => r.table === 'note_section' && r.values.note_id === note.values.id);
    if (note.values.note_kind === ADDENDUM_NOTE_KIND) {
      require(sections.length === 1 && sections[0].values.section === ADDENDUM_SECTION
        && (sections[0].values.structured as Record<string, unknown>).queryId === query.values.id, 'addendum clarification');
      continue;
    }
    require(sections.length === 5 && LEGAL_NOTE_SECTIONS.every((s) => sections.filter((r) => r.values.section === s).length === 1), 'five canonical sections');
    if (note.values.status !== ConsultationNoteStatus.SIGNED) continue;
    const narratives = Object.fromEntries(sections.map((s) => [s.values.section, decryptPhi(s.values.body_enc as Buffer)])) as Record<LegalNoteSection, string>;
    const orders = manifest.filter((r) => r.table === 'service_order' && r.values.note_id === note.values.id);
    const hash = new ConsultationNoteContentHashService().hashNoteContent({
      noteId: String(note.values.id), tenantId: TENANT_ID, visitId: String(note.values.visit_id),
      encounterId: String(note.values.encounter_id), noteKind: LEGAL_NOTE_KIND, sectionNarratives: narratives,
      serviceOrders: orders.map(({ values: v }) => ({ id: String(v.id), code: String(v.code),
        startedAt: v.started_at instanceof Date ? v.started_at.toISOString() : null,
        endedAt: v.ended_at instanceof Date ? v.ended_at.toISOString() : null,
        measuredMinutes: v.started_at instanceof Date && v.ended_at instanceof Date ? Math.floor((v.ended_at.getTime() - v.started_at.getTime()) / 60000) : null,
        units: v.units == null ? null : Number(v.units),
      })),
    });
    require(Buffer.isBuffer(note.values.content_hash) && note.values.content_hash.equals(hash), 'signed content hash');
  }
}

const CANONICAL_MEASURED_MINUTES_EXPRESSION = `CASE
  WHEN started_at IS NULL OR ended_at IS NULL THEN NULL
  ELSE floor(EXTRACT(EPOCH FROM (ended_at - started_at)) / 60)::integer
END`;

const SAFE_IDENTIFIER = /^[a-z][a-z0-9_]*$/;
const VOLATILE_COLUMNS = new Set([
  'created_at',
  'updated_at',
  'created_by',
  'updated_by',
  'imported_at',
  'received_at',
  'generated_at',
  'extracted_at',
]);

function quoteIdentifier(value: string): string {
  if (!SAFE_IDENTIFIER.test(value)) throw new Error(`Unsafe SQL identifier: ${value}`);
  return `"${value}"`;
}

function pgValue(value: SeedValue): unknown {
  if (value === null || Buffer.isBuffer(value) || value instanceof Date || typeof value !== 'object') return value;
  return JSON.stringify(value);
}

function canonicalTimestamp(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString().slice(0, 19);
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value)) return value.slice(0, 19);
  return null;
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson);
  if (value && typeof value === 'object' && !Buffer.isBuffer(value) && !(value instanceof Date)) {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, child]) => [key, sortJson(child)]));
  }
  return value;
}

/** Compare decimal values without coercing missing values or rounding driver strings.
 * pg returns numeric/decimal columns as decimal strings, while integer/float
 * columns and JSON projections may already be finite JavaScript numbers. */
function canonicalSeedDecimal(value: unknown): string | null {
  let text: string;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    text = value.toString();
  } else if (typeof value === 'string') text = value.trim();
  else if (typeof value === 'bigint') text = value.toString();
  else return null;
  const match = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(text);
  if (!match) return null;
  const fraction = match[3] ?? match[4] ?? '';
  const digits = `${match[2] ?? ''}${fraction}`.replace(/^0+/, '');
  if (digits.length === 0) return '0';
  const significant = digits.replace(/0+$/, '');
  const exponent = BigInt(match[5] ?? '0') - BigInt(fraction.length) + BigInt(digits.length - significant.length);
  return `${match[1] === '-' ? '-' : ''}${significant}e${exponent}`;
}

function valuesEqual(actual: unknown, expected: SeedValue): boolean {
  if (expected === null) return actual === null || actual === undefined;
  if (Buffer.isBuffer(expected)) return bufferValue(actual)?.equals(expected) === true;
  if (expected instanceof Date) return canonicalTimestamp(actual) === canonicalTimestamp(expected);
  if (typeof expected === 'number') {
    const expectedDecimal = canonicalSeedDecimal(expected);
    return expectedDecimal !== null && canonicalSeedDecimal(actual) === expectedDecimal;
  }
  if (typeof expected === 'object') {
    return JSON.stringify(sortJson(actual)) === JSON.stringify(sortJson(expected));
  }
  return actual === expected;
}

export function isCompatibleSeedRow(row: SeedRow, actual: Record<string, unknown>): boolean {
  if (Object.prototype.hasOwnProperty.call(actual, 'deleted_at') && actual.deleted_at != null) return false;
  const ignored = new Set([...VOLATILE_COLUMNS, ...(row.ignoreColumns ?? [])]);
  for (const [column, expected] of Object.entries(row.values)) {
    if (ignored.has(column)) continue;
    const comparator = row.comparators?.[column];
    if (comparator ? !comparator(actual[column]) : !valuesEqual(actual[column], expected)) return false;
  }
  return true;
}

function identitySql(row: SeedRow): { sql: string; values: unknown[] } {
  const values: unknown[] = [];
  const predicates = row.identities.map((identity) => {
    const columns = Object.entries(identity);
    if (columns.length === 0) throw new Error(`${row.key} contains an empty identity`);
    return `(${columns.map(([column, value]) => {
      values.push(pgValue(value));
      return `t.${quoteIdentifier(column)} IS NOT DISTINCT FROM $${values.length}`;
    }).join(' AND ')})`;
  });
  return { sql: predicates.join(' OR '), values };
}

async function inspectOneRow(client: SqlClient, row: SeedRow, lockRows: boolean): Promise<{
  state: 'missing' | 'unchanged' | 'conflict';
  reason?: string;
}> {
  const identity = identitySql(row);
  // JSON.parse would round PostgreSQL NUMERIC before compatibility checking.
  // Override only numeric-expected scalars with exact text; SQL NULL stays JSON null.
  const numericProjection = Object.entries(row.values).filter(([, value]) => typeof value === 'number')
    .map(([column]) => {
      const identifier = quoteIdentifier(column);
      return `jsonb_build_object('${column}', t.${identifier}::text)`;
    });
  const projection = ['to_jsonb(t)', ...numericProjection].join(' || ');
  const result = await client.query<{ data: Record<string, unknown> }>(
    `SELECT ${projection} AS data FROM ${quoteIdentifier(row.table)} t WHERE ${identity.sql}${lockRows ? ' FOR KEY SHARE' : ''}`,
    identity.values,
  );
  const unique = new Map<string, Record<string, unknown>>();
  for (const candidate of result.rows) {
    const data = candidate.data;
    const identityKey = typeof data.id === 'string'
      ? data.id
      : JSON.stringify(sortJson(data));
    unique.set(identityKey, data);
  }
  const candidates = [...unique.values()];
  if (candidates.length === 0) return { state: 'missing' };
  if (candidates.length > 1) return { state: 'conflict', reason: 'multiple rows match deterministic or natural identities' };
  if (!isCompatibleSeedRow(row, candidates[0])) return { state: 'conflict', reason: 'existing business values are incompatible' };
  return { state: 'unchanged' };
}

function requiredSchema(manifest: readonly SeedRow[]): Map<string, Set<string>> {
  const required = new Map<string, Set<string>>();
  for (const row of manifest) {
    const columns = required.get(row.table) ?? new Set<string>();
    Object.keys(row.values).forEach((column) => columns.add(column));
    row.identities.forEach((identity) => Object.keys(identity).forEach((column) => columns.add(column)));
    required.set(row.table, columns);
  }
  const serviceOrder = required.get('service_order') ?? new Set<string>();
  serviceOrder.add('measured_minutes');
  required.set('service_order', serviceOrder);
  return required;
}

async function inspectSchema(client: SqlClient, manifest: readonly SeedRow[]): Promise<string[]> {
  const required = requiredSchema(manifest);
  const tables = [...required.keys()].sort();
  const result = await client.query<{ table_name: string; column_name: string; data_type: string; udt_name: string }>(`
    SELECT table_name, column_name, data_type, udt_name
    FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = ANY($1::text[])
  `, [tables]);
  const present = new Map<string, Set<string>>();
  for (const row of result.rows) {
    const columns = present.get(row.table_name) ?? new Set<string>();
    columns.add(row.column_name);
    present.set(row.table_name, columns);
  }
  const conflicts: string[] = [];
  for (const [table, columns] of required) {
    if (!present.has(table)) {
      conflicts.push(`schema:${table}:missing_table`);
      continue;
    }
    for (const column of columns) {
      if (!present.get(table)?.has(column)) conflicts.push(`schema:${table}.${column}:missing_column`);
    }
  }
  if (conflicts.length > 0) return conflicts;

  // Prisma and the migration chain disagree on denial_case.appeal_draft.
  // Support only the inspected TEXT serialization or JSONB representation;
  // never silently accept arbitrary column types or a legacy TEXT appeal.
  for (const [table, columnName, allowed] of [
    ['denial_case', 'appeal_draft', ['text', 'jsonb']],
    ['appeal', 'appeal_draft', ['jsonb']],
    ['provenance', 'rule_ids', ['_text']],
    ['provenance', 'model_invocation_id', ['uuid']],
  ] as const) {
    const field = result.rows.find((r) => r.table_name === table && r.column_name === columnName);
    if (!field || !(allowed as readonly string[]).includes(field.udt_name)) {
      conflicts.push(`schema:${table}.${columnName}:incompatible_type`);
    }
  }

  const measured = await client.query<{
    data_type: string;
    udt_name: string;
    is_nullable: string;
    is_generated: string;
    generation_expression: string | null;
  }>(`
    SELECT data_type, udt_name, is_nullable, is_generated, generation_expression
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'service_order'
      AND column_name = 'measured_minutes'
  `);
  const column = measured.rows[0];
  if (measured.rows.length !== 1
    || column.data_type !== 'integer'
    || column.udt_name !== 'int4'
    || column.is_nullable !== 'YES'
    || column.is_generated !== 'ALWAYS'
    || !generatedExpressionMatches(column.generation_expression, CANONICAL_MEASURED_MINUTES_EXPRESSION)) {
    conflicts.push('schema:service_order.measured_minutes:unknown_or_incompatible_generated_semantics');
  }
  return conflicts;
}

async function inspectVisibility(client: SqlClient, manifest: readonly SeedRow[]): Promise<string[]> {
  const tables = [...new Set(manifest.map((row) => row.table))].sort();
  const result = await client.query<{ table_name: string; visibility_authoritative: boolean }>(`
    SELECT c.relname AS table_name,
      (r.rolsuper OR r.rolbypassrls OR NOT c.relrowsecurity
       OR (pg_has_role(current_user, c.relowner, 'USAGE') AND NOT c.relforcerowsecurity))
       AS visibility_authoritative
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_roles r ON r.rolname = current_user
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      AND c.relname = ANY($1::text[])
  `, [tables]);
  const visibility = new Map(result.rows.map((row) => [row.table_name, row.visibility_authoritative]));
  return tables
    .filter((table) => visibility.get(table) !== true)
    .map((table) => `visibility:${table}:not_authoritative`);
}

async function inspectUnexpectedBusinessRows(
  client: SqlClient,
  manifest: readonly SeedRow[],
  lockRows: boolean,
): Promise<string[]> {
  const conflicts: string[] = [];
  const noteRows = manifest.filter((row) => row.table === 'note_section');
  const noteIds = [...new Set(noteRows.map((row) => String(row.values.note_id)))];
  const notes = await client.query<{ id: string; note_id: string; section: string }>(
    `SELECT id, note_id, section FROM note_section WHERE note_id = ANY($1::uuid[])${lockRows ? ' FOR KEY SHARE' : ''}`,
    [noteIds],
  );
  const expectedSections = new Set(noteRows.map((row) => `${row.values.note_id}:${row.values.section}`));
  for (const row of notes.rows) {
    if (!expectedSections.has(`${row.note_id}:${row.section}`)) conflicts.push(`note_section:${row.id}:unexpected_business_row`);
  }

  const itemRows = manifest.filter((row) => row.table === 'eligibility_check_item');
  const checkIds = [...new Set(itemRows.map((row) => String(row.values.eligibility_check_id)))];
  const items = await client.query<{ id: string; eligibility_check_id: string; check_type: string }>(
    `SELECT id, eligibility_check_id, check_type FROM eligibility_check_item WHERE eligibility_check_id = ANY($1::uuid[])${lockRows ? ' FOR KEY SHARE' : ''}`,
    [checkIds],
  );
  const expectedItems = new Set(itemRows.map((row) => `${row.values.eligibility_check_id}:${row.values.check_type}`));
  for (const row of items.rows) {
    if (!expectedItems.has(`${row.eligibility_check_id}:${row.check_type}`)) conflicts.push(`eligibility_check_item:${row.id}:unexpected_business_row`);
  }

  const remitRows = manifest.filter((row) => row.table === 'remit_line');
  const remittanceIds = manifest.filter((row) => row.table === 'remittance').map((row) => String(row.values.id));
  const remitLines = await client.query<{ id: string; remittance_id: string; activity_id: string }>(
    `SELECT id, remittance_id, activity_id FROM remit_line WHERE remittance_id = ANY($1::uuid[])${lockRows ? ' FOR KEY SHARE' : ''}`,
    [remittanceIds],
  );
  const expectedRemitLines = new Set(remitRows.map((row) => `${row.values.remittance_id}:${row.values.activity_id}`));
  for (const row of remitLines.rows) {
    if (!expectedRemitLines.has(`${row.remittance_id}:${row.activity_id}`)) conflicts.push(`remit_line:${row.id}:unexpected_business_row`);
  }

  const pat30DenialId = makeUuid(UUID_PREFIX.DENIAL, 30);
  const pat30Children = await client.query<{ kind: string; id: string }>(`
    SELECT 'appeal'::text AS kind, id FROM appeal WHERE denial_case_id = $1
    UNION ALL
    SELECT 'evidence_item'::text AS kind, id FROM evidence_item WHERE denial_case_id = $1
  `, [pat30DenialId]);
  for (const row of pat30Children.rows) conflicts.push(`${row.kind}:${row.id}:PAT-030_must_be_pre-appeal`);
  return conflicts;
}

export async function preflightSeed(
  client: SqlClient,
  manifest: readonly SeedRow[],
  lockRows = false,
): Promise<PreflightResult> {
  validateSeedManifest(manifest);
  const schemaConflicts = await inspectSchema(client, manifest);
  if (schemaConflicts.length > 0) return { missingKeys: [], unchangedKeys: [], conflicts: schemaConflicts };
  const authoritativeConflicts = await inspectAuthoritativeSeedSchema(client);
  if (authoritativeConflicts.length > 0) return { missingKeys: [], unchangedKeys: [], conflicts: authoritativeConflicts };
  const visibilityConflicts = await inspectVisibility(client, manifest);
  if (visibilityConflicts.length > 0) return { missingKeys: [], unchangedKeys: [], conflicts: visibilityConflicts };

  const missingKeys: string[] = [];
  const unchangedKeys: string[] = [];
  const conflicts: string[] = [];
  for (const row of manifest) {
    const inspection = await inspectOneRow(client, row, lockRows);
    if (inspection.state === 'missing') missingKeys.push(row.key);
    else if (inspection.state === 'unchanged') unchangedKeys.push(row.key);
    else conflicts.push(`${row.key}:${inspection.reason ?? 'conflict'}`);
  }
  conflicts.push(...await inspectUnexpectedBusinessRows(client, manifest, lockRows));
  return { missingKeys, unchangedKeys, conflicts };
}

export async function insertSeedRow(client: SqlClient, row: SeedRow): Promise<void> {
  if ('measured_minutes' in row.values) throw new Error(`${row.key} attempts to write a generated column`);
  const entries = Object.entries(row.values);
  const columns = entries.map(([column]) => quoteIdentifier(column)).join(', ');
  const placeholders = entries.map((_, index) => `$${index + 1}`).join(', ');
  const result = await client.query(
    `INSERT INTO ${quoteIdentifier(row.table)} (${columns}) VALUES (${placeholders})`,
    entries.map(([column, value]) => row.table === 'provenance' && column === 'rule_ids' ? value : pgValue(value)),
  );
  if (result.rowCount !== 1) throw new Error(`${row.key} insert affected ${result.rowCount ?? 0} rows`);
}

interface AssertionRow extends Record<string, unknown> {
  pat029_invalid: number;
  pat030_invalid: number;
  pat030_children: number;
  authorization_mismatch: number;
  remit_cpt_mismatch: number;
  eligibility_invalid: number;
  note_section_invalid: number;
  measured_minutes_invalid: number;
}

export async function assertSeededScenarios(client: SqlClient, manifest: readonly SeedRow[]): Promise<void> {
  validateSeedManifest(manifest);
  const orderIds = manifest.filter((row) => row.table === 'service_order').map((row) => String(row.values.id));
  const authIds = manifest.filter((row) => row.table === 'authorization_request').map((row) => String(row.values.id));
  const remitLineIds = manifest.filter((row) => row.table === 'remit_line').map((row) => String(row.values.id));
  const checkIds = manifest.filter((row) => row.table === 'eligibility_check').map((row) => String(row.values.id));
  const noteIds = manifest.filter((row) => row.table === 'consultation_note' && row.values.note_kind === LEGAL_NOTE_KIND).map((row) => String(row.values.id));
  const pat29RemitId = makeUuid(UUID_PREFIX.REMIT, 29);
  const pat30DenialId = makeUuid(UUID_PREFIX.DENIAL, 30);

  const result = await client.query<AssertionRow>(`
    SELECT
      (SELECT count(*)::int FROM remittance r
       WHERE r.id = $1::uuid AND (r.parse_status <> 'PENDING'
         OR EXISTS (SELECT 1 FROM remit_line rl WHERE rl.remittance_id = r.id))) AS pat029_invalid,
      (SELECT count(*)::int FROM denial_case d
       WHERE d.id = $2::uuid AND NOT (
         d.denial_code = 'CO-252' AND d.root_cause = 'DOCUMENTATION'
         AND d.status = 'IDENTIFIED' AND d.appeal_draft IS NULL)) AS pat030_invalid,
      ((SELECT count(*) FROM appeal a WHERE a.denial_case_id = $2::uuid)
       + (SELECT count(*) FROM evidence_item e WHERE e.denial_case_id = $2::uuid))::int AS pat030_children,
      (SELECT count(*)::int FROM authorization_request ar
       JOIN service_order so ON so.id = ar.service_order_id
       WHERE ar.id = ANY($3::uuid[]) AND so.authorization_number IS DISTINCT FROM ar.decision_code) AS authorization_mismatch,
      (SELECT count(*)::int FROM remit_line rl
       JOIN service_line sl ON sl.id = rl.service_line_id
       WHERE rl.id = ANY($4::uuid[]) AND rl.code IS DISTINCT FROM sl.code) AS remit_cpt_mismatch,
      (SELECT count(*)::int FROM (
         SELECT ec.id
         FROM eligibility_check ec
         LEFT JOIN eligibility_check_item eci ON eci.eligibility_check_id = ec.id
         WHERE ec.id = ANY($5::uuid[])
         GROUP BY ec.id, ec.outcome
         HAVING count(eci.id) <> 4
            OR count(DISTINCT eci.check_type) <> 4
            OR bool_or(eci.check_type NOT IN ('MEMBERSHIP_ACTIVE', 'COVERAGE_VALID_ON_SERVICE_DATE', 'DEMOGRAPHIC_MATCH', 'PROCEDURE_COVERED'))
            OR (ec.outcome = 'PENDING' AND bool_or(eci.result <> 'PENDING'))
       ) invalid_eligibility) AS eligibility_invalid,
      (SELECT count(*)::int FROM (
         SELECT n.id
         FROM consultation_note n
         LEFT JOIN note_section ns ON ns.note_id = n.id
         WHERE n.id = ANY($6::uuid[])
         GROUP BY n.id
         HAVING count(ns.id) <> 5
            OR count(DISTINCT ns.section) <> 5
            OR bool_or(ns.section NOT IN ('CHIEF_COMPLAINT', 'HPI', 'HISTORIES', 'PHYSICAL_EXAMINATION', 'MDM'))
       ) invalid_notes) AS note_section_invalid,
      (SELECT count(*)::int FROM service_order so
       WHERE so.id = ANY($7::uuid[])
         AND so.measured_minutes IS DISTINCT FROM CASE
           WHEN so.started_at IS NULL OR so.ended_at IS NULL THEN NULL
           ELSE floor(EXTRACT(EPOCH FROM (so.ended_at - so.started_at)) / 60)::integer
         END) AS measured_minutes_invalid
  `, [pat29RemitId, pat30DenialId, authIds, remitLineIds, checkIds, noteIds, orderIds]);
  const assertions = result.rows[0];
  if (!assertions) throw new Error('Post-seed assertions returned no result');
  const failures = Object.entries(assertions).filter(([, value]) => Number(value) !== 0);
  if (failures.length > 0) {
    throw new Error(`Post-seed assertions failed: ${failures.map(([key, value]) => `${key}=${value}`).join(', ')}`);
  }
  // Re-read exact values before COMMIT: verifies extension relationships and
  // signed hashes against the validated manifest, including missing rows.
  const verifiedTables = new Set([...Object.keys(EXTENSION_TABLE_COUNTS), 'appeal', 'denial_case', 'consultation_note', 'note_section']);
  for (const row of manifest.filter((r) => verifiedTables.has(r.table))) {
    const inspection = await inspectOneRow(client, row, false);
    if (inspection.state !== 'unchanged') throw new Error(`Post-seed assertion failed: ${row.key}:${inspection.state}`);
  }
}

export async function withTransaction<T>(client: SqlClient, work: (client: SqlClient) => Promise<T>): Promise<T> {
  await client.query('BEGIN');
  try {
    await client.query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      const detail = rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
      if (error instanceof Error) error.message = `${error.message}; rollback also failed: ${detail}`;
    }
    throw error;
  }
}

/** Local tenant context never substitutes for the global identity/RLS preflight. */
export async function withSeedTenantTransaction<T>(client: SqlClient, work: (client: SqlClient) => Promise<T>): Promise<T> {
  return withTransaction(client, async (transactionClient) => {
    await transactionClient.query("SELECT set_config('app.tenant_id', $1, true)", [TENANT_ID]);
    const context = await transactionClient.query<{ tenant_id: string }>("SELECT current_setting('app.tenant_id', true) AS tenant_id");
    if (context.rows.length !== 1 || context.rows[0].tenant_id !== TENANT_ID) throw new Error('Seed tenant context unavailable or mismatched');
    return work(transactionClient);
  });
}

export const postgresSeedAdapter: SeedAdapter<SqlClient> = {
  preflight: preflightSeed,
  insert: insertSeedRow,
  assert: assertSeededScenarios,
  transaction: withSeedTenantTransaction,
};

export class SeedConflictError extends Error {
  constructor(readonly conflicts: readonly string[]) {
    super(`Seeder preflight found ${conflicts.length} conflict(s): ${conflicts.join('; ')}`);
    this.name = 'SeedConflictError';
  }
}

function groupedCounts(manifest: readonly SeedRow[], keys: ReadonlySet<string>, field: 'table' | 'scenario'): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const row of manifest) {
    if (!keys.has(row.key)) continue;
    counts[row[field]] = (counts[row[field]] ?? 0) + 1;
  }
  return counts;
}

function countReport(
  manifest: readonly SeedRow[],
  verifiedKeys: readonly string[],
  field: 'table' | 'scenario',
): Record<string, { expected: number; verified: number }> {
  const allKeys = new Set(manifest.map((row) => row.key));
  const expected = groupedCounts(manifest, allKeys, field);
  const verified = groupedCounts(manifest, new Set(verifiedKeys), field);
  return Object.fromEntries(Object.keys(expected).sort().map((key) => [key, {
    expected: expected[key],
    verified: verified[key] ?? 0,
  }]));
}

export async function runSeedWorkflow<Client>(
  mode: SeedMode,
  manifest: readonly SeedRow[],
  adapter: SeedAdapter<Client>,
  client: Client,
): Promise<SeedRunReport> {
  validateSeedRows(manifest);
  const initial = await adapter.preflight(client, manifest, false);
  if (initial.conflicts.length > 0) throw new SeedConflictError(initial.conflicts);
  if (mode === 'dry-run') {
    return {
      mode,
      inserted: 0,
      unchanged: initial.unchangedKeys.length,
      conflict: 0,
      plannedInserts: initial.missingKeys.length,
      tables: countReport(manifest, initial.unchangedKeys, 'table'),
      scenarios: countReport(manifest, initial.unchangedKeys, 'scenario'),
    };
  }

  return adapter.transaction(client, async (transactionClient) => {
    const locked = await adapter.preflight(transactionClient, manifest, true);
    if (locked.conflicts.length > 0) throw new SeedConflictError(locked.conflicts);
    const byKey = new Map(manifest.map((row) => [row.key, row]));
    let inserted = 0;
    for (const key of locked.missingKeys) {
      const row = byKey.get(key);
      if (!row) throw new Error(`Preflight returned an unknown manifest key: ${key}`);
      await adapter.insert(transactionClient, row);
      inserted += 1;
    }
    const verified = await adapter.preflight(transactionClient, manifest, true);
    if (verified.conflicts.length > 0) throw new SeedConflictError(verified.conflicts);
    if (verified.missingKeys.length > 0) {
      throw new Error(`Post-seed verification still has missing rows: ${verified.missingKeys.join(', ')}`);
    }
    await adapter.assert(transactionClient, manifest);
    return {
      mode,
      inserted,
      unchanged: locked.unchangedKeys.length,
      conflict: 0,
      plannedInserts: locked.missingKeys.length,
      tables: countReport(manifest, verified.unchangedKeys, 'table'),
      scenarios: countReport(manifest, verified.unchangedKeys, 'scenario'),
    };
  });
}

export function parseSeedMode(args: readonly string[]): SeedMode {
  const dryRun = args.includes('--dry-run');
  const apply = args.includes('--apply');
  if (dryRun && apply) throw new Error('Choose exactly one mode: --dry-run or --apply');
  const unknown = args.filter((arg) => arg !== '--dry-run' && arg !== '--apply' && arg !== '--help' && !arg.startsWith('--url='));
  if (unknown.length > 0) throw new Error(`Unknown argument(s): ${unknown.join(', ')}`);
  return apply ? 'apply' : 'dry-run';
}

export function resolveSeedDatabaseSettings(args: readonly string[], env: NodeJS.ProcessEnv = process.env): DatabaseSettings {
  const argument = args.find((arg) => arg.startsWith('--url='))?.slice('--url='.length).trim();
  const url = argument || env.AURORA_DATABASE_URL?.trim() || env.DATABASE_URL?.trim();
  const host = env.DB_HOST?.trim();
  // Match PrismaService's environment-based region resolution.
  const region = env.AWS_REGION ?? (host?.includes('us-east-1') ? 'us-east-1' : 'me-central-1');
  if (url) return { authMode: 'password', url, region };
  const port = Number(env.DB_PORT);
  const name = env.DB_NAME?.trim();
  const user = env.DB_USER?.trim();
  if (env.DB_AUTH_MODE === 'iam' && host && name && user && Number.isInteger(port) && port > 0 && port <= 65535) {
    return { authMode: 'iam', host, port, name, user, region };
  }
  throw new Error('Database configuration required: --url, AURORA_DATABASE_URL, DATABASE_URL, or IAM with DB_HOST/DB_PORT/DB_NAME/DB_USER');
}

export function createSeedPoolConfig(settings: DatabaseSettings): PoolConfig {
  // Retain the existing explicit URL behavior; IAM uses the application pool helper.
  return settings.authMode === 'password'
    ? { connectionString: settings.url }
    : createDatabasePoolConfig(settings);
}

function printReport(report: SeedRunReport): void {
  console.log(`\nMode: ${report.mode === 'dry-run' ? 'DRY RUN (zero writes)' : 'APPLY'}`);
  console.log(`INSERTED:  ${report.inserted}`);
  console.log(`UNCHANGED: ${report.unchanged}`);
  console.log(`CONFLICT:  ${report.conflict}`);
  if (report.mode === 'dry-run') console.log(`WOULD INSERT: ${report.plannedInserts}`);
  console.log('\nVerified table counts:');
  console.table(Object.entries(report.tables).map(([table, counts]) => ({ table, ...counts })));
  console.log('\nVerified scenario counts:');
  console.table(Object.entries(report.scenarios).map(([scenario, counts]) => ({ scenario, ...counts })));
}

async function main(args: readonly string[]): Promise<void> {
  if (args.includes('--help')) {
    console.log('Usage: seed-rcm-mock-data [--dry-run | --apply] [--url=postgresql://...]');
    console.log('Default mode: --dry-run (no writes). --apply is required for mutation.');
    return;
  }
  const mode = parseSeedMode(args);
  const databaseSettings = resolveSeedDatabaseSettings(args);
  const manifest = buildSeedManifest();
  const pool = new Pool(createSeedPoolConfig(databaseSettings));
  let client: PoolClient | null = null;
  console.log('Medexa RCM mock-data seeder');
  console.log(`Connection mode: ${databaseSettings.authMode === 'iam' ? 'Aurora IAM' : 'URL'}`);
  console.log(`Tenant: ${TENANT_ID}`);
  console.log(`Mode: ${mode === 'dry-run' ? 'DRY RUN; no writes will be attempted' : 'APPLY; insert missing rows only'}`);
  try {
    client = await pool.connect();
    const report = await runSeedWorkflow(mode, manifest, postgresSeedAdapter, client);
    printReport(report);
  } finally {
    client?.release();
    await pool.end();
  }
}

export function runSeedCli(args: readonly string[] = process.argv.slice(2)): Promise<void> {
  return main(args).catch((error: unknown) => {
    if (error instanceof SeedConflictError) {
      console.error(`CONFLICT: ${error.conflicts.length}`);
      for (const conflict of error.conflicts) console.error(`  - ${conflict}`);
    } else {
      // Driver/SDK errors may contain connection strings or temporary IAM tokens.
      console.error('RCM seed failed. Check database configuration and preflight requirements.');
    }
    process.exitCode = 1;
  });
}

if (require.main === module) {
  void runSeedCli();
}
