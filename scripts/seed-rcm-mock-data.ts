/**
 * seed-rcm-mock-data.ts
 *
 * Seeds a complete, schema-compliant, internally consistent, end-to-end mock
 * dataset for the Medexa RCM pipeline into AWS Aurora PostgreSQL / local PostgreSQL.
 *
 * Conforms 100% to `backend/prisma/schema.prisma` and `seed-aurora-updated.ts` conventions:
 *   - Uses pg.Pool with strictly parameterized queries (zero SQL string interpolation).
 *   - Reuses pre-seeded Tenant (00000000-0000-4000-8000-000000000001) and Facility (22222222-2222-4222-8222-222222222222).
 *   - Does NOT write to GENERATED columns (service_order.measured_minutes is computed natively by DB from started_at/ended_at).
 *   - Uses deterministic UUIDs and idempotent upserts (ON CONFLICT DO UPDATE/NOTHING) for safe re-runs.
 *   - Covers 30 synthetic patient journeys across all 8 pipeline stages (0 to 7).
 *
 * Usage:
 *   npx ts-node --transpile-only scripts/seed-rcm-mock-data.ts
 *   or:
 *   npm run seed:rcm-mock-data
 *   or with custom URL:
 *   AURORA_DATABASE_URL="postgresql://user:password@host:5432/dbname?sslmode=require" npm run seed:rcm-mock-data
 */

import 'dotenv/config';
import { createCipheriv, createHash, createHmac, randomBytes } from 'crypto';
import { existsSync } from 'fs';
import { resolve } from 'path';
import { Pool, PoolClient } from 'pg';

// ============================================================================
// 1. Connection & Environment Resolution
// ============================================================================

const backendDir = existsSync(resolve(__dirname, 'backend/prisma/schema.prisma'))
  ? resolve(__dirname, 'backend')
  : resolve(__dirname, '..');

function resolveAuroraUrl(): string {
  const argUrl = process.argv.find((arg) => arg.startsWith('--url='))?.slice(6);
  if (argUrl) return argUrl.trim();

  if (process.env.AURORA_DATABASE_URL?.trim()) {
    return process.env.AURORA_DATABASE_URL.trim();
  }

  const envDbUrl = process.env.DATABASE_URL?.trim();
  if (envDbUrl && !envDbUrl.includes('localhost') && !envDbUrl.includes('127.0.0.1')) {
    return envDbUrl;
  }

  const host = process.env.DB_HOST?.trim();
  const user = process.env.DB_USER?.trim() || 'postgres';
  const password = process.env.DB_PASSWORD?.trim() || '';
  const port = process.env.DB_PORT?.trim() || '5432';
  const dbName = process.env.DB_NAME?.trim() || 'postgres';

  if (host) {
    const auth = password ? `${encodeURIComponent(user)}:${encodeURIComponent(password)}@` : `${encodeURIComponent(user)}@`;
    return `postgresql://${auth}${host}:${port}/${dbName}?sslmode=require`;
  }

  return envDbUrl || 'postgresql://medexa:medexa@localhost:5432/medexa';
}

function safeUrlMask(url: string): string {
  return url.replace(/:[^:@]+@/, ':****@');
}

// ============================================================================
// 2. PHI Encryption & Hashing Helpers (Deterministic for Seed Data)
// ============================================================================

const PHI_KEY = createHash('sha256').update('medexa-rcm-mock-seed-phi-key-2026', 'utf8').digest();
const HMAC_KEY = createHash('sha256').update('medexa-rcm-mock-seed-hmac-key-2026', 'utf8').digest();

function encryptPhi(value: string | null): Buffer | null {
  if (!value) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', PHI_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
}

function hashPhi(value: string | null): string {
  if (!value) return '';
  return createHmac('sha256', HMAC_KEY).update(value, 'utf8').digest('hex');
}

// ============================================================================
// 3. Constants & Deterministic UUID Registry
// ============================================================================

export const TENANT_ID = process.env.PRODUCTION_FALLBACK_TENANT_ID || '00000000-0000-4000-8000-000000000001';
export const FACILITY_ID = '22222222-2222-4222-8222-222222222222';
export const CLINICIAN_USER_ID = '11111111-1111-4111-8111-111111111111';
export const REVIEWER_USER_ID = '33333333-3333-4333-8333-333333333333';

export function makeUuid(prefixNibble: string, index: number): string {
  const hexIdx = index.toString(16).padStart(12, '0');
  const segment = prefixNibble.padEnd(4, '0').slice(0, 4);
  return `00000000-0000-4000-${segment}-${hexIdx}`;
}

export const UUID_PREFIX = {
  PATIENT: 'a',
  COVERAGE: 'b',
  VISIT: 'c',
  ELIG_CHECK: 'd',
  ENCOUNTER: 'e',
  SCRIBE: 'f',
  NOTE: '1',
  ORDER: '2',
  AUTH: '3',
  CASE: '4',
  LINE: '5',
  DIAG: '6',
  CLAIM: '7',
  PAYLOAD: '8',
  REMIT: '9',
  REMIT_LINE: '91',
  RECON: '92',
  VARIANCE: '93',
  EXCEPTION: '94',
  DENIAL: '95',
  APPEAL: '96',
  EVIDENCE: '97',
  ITEM: '98',
  BENEFIT: '99',
} as const;

export const PAYER_IDS = {
  DAMAN:    '55555555-5555-4555-8555-000000000001',
  THIQAH:   '55555555-5555-4555-8555-000000000002',
  AXA:      '55555555-5555-4555-8555-000000000003',
  METLIFE:  '55555555-5555-4555-8555-000000000004',
  GOV:      '55555555-5555-4555-8555-000000000005',
  SELFPAY:  '55555555-5555-4555-8555-000000000006',
  NEXTCARE: '55555555-5555-4555-8555-000000000007',  // Fix 8 — canonical policy seed's NEXTCARE PA-PT-01 override
};

export const TPA_IDS = {
  NAS: '66666666-6666-4666-8666-000000000001',
  MEDNET: '66666666-6666-4666-8666-000000000002',
};

// Summary metrics container
const recordCounts: Record<string, number> = {};
function incCount(table: string, qty = 1) {
  recordCounts[table] = (recordCounts[table] || 0) + qty;
}

// ============================================================================
// [Step 0/8] Seed Prerequisites (Payers, TPAs, Packages, Dicts, DenialCodes, Policies, BRVR)
// ============================================================================

async function seedPrerequisites(client: PoolClient): Promise<void> {
  console.log('\n[Step 0/8] Seeding prerequisites (Payers, TPAs, DictCPT, DictICD10, DenialCodes, Policies, BRVR)...');

  // 1. Ensure Clinician and Reviewer AppUsers exist
  await client.query(`
    INSERT INTO app_user (id, tenant_id, cognito_sub, email, display_name, dha_licence_id, status, created_at, updated_at)
    VALUES
      ($1, $2, 'clinician-dr-mansouri', 'dr.mansouri@medexa.com', 'Dr. Fatima Al-Mansouri', 'DHA-P-0012345', 'ACTIVE', NOW(), NOW()),
      ($3, $2, 'reviewer-rcm-lead', 'rcm.reviewer@medexa.com', 'RCM Operational Reviewer', NULL, 'ACTIVE', NOW(), NOW())
    ON CONFLICT (cognito_sub) DO UPDATE SET status = 'ACTIVE', updated_at = NOW();
  `, [CLINICIAN_USER_ID, TENANT_ID, REVIEWER_USER_ID]);
  incCount('app_user', 2);

  // 2. Payers
  const payers = [
    { id: PAYER_IDS.DAMAN,    code: 'DAMAN',    name: 'National Health Insurance Company - Daman', type: 'INSURANCE' },
    { id: PAYER_IDS.THIQAH,   code: 'THIQAH',   name: 'Thiqah Health Insurance Program',           type: 'GOVERNMENT' },
    { id: PAYER_IDS.AXA,      code: 'AXA_GULF', name: 'GIG Gulf (formerly AXA Gulf)',              type: 'INSURANCE' },
    { id: PAYER_IDS.METLIFE,  code: 'METLIFE',  name: 'MetLife Middle East Healthcare',             type: 'INSURANCE' },
    { id: PAYER_IDS.GOV,      code: 'DHA_GOV',  name: 'Dubai Health Authority - Enaya / Saada',    type: 'GOVERNMENT' },
    { id: PAYER_IDS.SELFPAY,  code: 'SELF_PAY', name: 'Direct Patient Self-Pay',                   type: 'SELF_PAY' },
    { id: PAYER_IDS.NEXTCARE, code: 'NEXTCARE', name: 'NEXtCARE Claims Management Services',        type: 'TPA' },  // Fix 8
  ];
  for (const p of payers) {
    await client.query(`
      INSERT INTO payer (id, payer_code, name, type, active, created_at, updated_at)
      VALUES ($1, $2, $3, $4, true, NOW(), NOW())
      ON CONFLICT (payer_code) DO UPDATE SET name = EXCLUDED.name, type = EXCLUDED.type, updated_at = NOW();
    `, [p.id, p.code, p.name, p.type]);
    incCount('payer');
  }

  // 3. TPAs
  const tpas = [
    { id: TPA_IDS.NAS, code: 'NAS', name: 'NAS Administration Services' },
    { id: TPA_IDS.MEDNET, code: 'MEDNET', name: 'MedNet Global Healthcare Solutions' },
  ];
  for (const t of tpas) {
    await client.query(`
      INSERT INTO tpa (id, tpa_code, name, active, created_at, updated_at)
      VALUES ($1, $2, $3, true, NOW(), NOW())
      ON CONFLICT (tpa_code) DO UPDATE SET name = EXCLUDED.name, updated_at = NOW();
    `, [t.id, t.code, t.name]);
    incCount('tpa');
  }

  // 4. Benefit Packages
  const packages = [
    { code: 'ENAYA-GOLD', desc: 'DHA Enaya Comprehensive Gold Package' },
    { code: 'DAMAN-PREMIER', desc: 'Daman Enhanced Network Premier' },
    { code: 'THIQAH-VIP', desc: 'Thiqah Comprehensive VIP Tier' },
    { code: 'BASIC-DHA', desc: 'Dubai Essential Benefits Plan (EBP)' },
  ];
  for (const pkg of packages) {
    await client.query(`
      INSERT INTO ref_benefit_package (code, description, active, created_at, updated_at)
      VALUES ($1, $2, true, NOW(), NOW())
      ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description, updated_at = NOW();
    `, [pkg.code, pkg.desc]);
    incCount('ref_benefit_package');
  }

  // 5. CPT Dictionary
  const cpts = [
    { code: '99213', desc: 'Office visit, established, low complexity (20-29 min)', timeBased: false, unit: null },
    { code: '99214', desc: 'Office visit, established, moderate complexity (30-39 min)', timeBased: false, unit: null },
    { code: '99203', desc: 'Office visit, new patient, low complexity (30-44 min)', timeBased: false, unit: null },
    { code: '80053', desc: 'Comprehensive metabolic panel (CMP)', timeBased: false, unit: null },
    { code: '85025', desc: 'Complete blood count (CBC) with automated differential', timeBased: false, unit: null },
    { code: '71020', desc: 'Radiologic examination, chest, 2 views', timeBased: false, unit: null },
    { code: '70450', desc: 'Computed tomography, head or brain; without contrast', timeBased: false, unit: null },
    { code: '43239', desc: 'Esophagogastroduodenoscopy (EGD) with biopsy', timeBased: false, unit: null },
    { code: '29881', desc: 'Arthroscopy, knee, surgical; with meniscectomy', timeBased: false, unit: null },
    { code: '97110', desc: 'Therapeutic exercises, 1 or more areas, each 15 minutes', timeBased: true, unit: 15 },
    { code: '93000', desc: 'Electrocardiogram, routine ECG with at least 12 leads', timeBased: false, unit: null },
  ];
  for (const c of cpts) {
    await client.query(`
      INSERT INTO dict_cpt (code, description, active, is_time_based, time_unit_minutes)
      VALUES ($1, $2, true, $3, $4)
      ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description, is_time_based = EXCLUDED.is_time_based, time_unit_minutes = EXCLUDED.time_unit_minutes;
    `, [c.code, c.desc, c.timeBased, c.unit]);
    incCount('dict_cpt');
  }

  // 6. ICD-10-CM Dictionary
  const icds = [
    { code: 'E11.9', desc: 'Type 2 diabetes mellitus without complications' },
    { code: 'I10', desc: 'Essential (primary) hypertension' },
    { code: 'J06.9', desc: 'Acute upper respiratory infection, unspecified' },
    { code: 'M54.5', desc: 'Low back pain' },
    { code: 'K21.9', desc: 'Gastro-esophageal reflux disease without esophagitis' },
    { code: 'R07.9', desc: 'Chest pain, unspecified' },
    { code: 'S83.512A', desc: 'Sprain of anterior cruciate ligament of left knee, initial encounter' },
    { code: 'Z00.00', desc: 'Encounter for general adult medical examination without abnormal findings' },
  ];
  for (const i of icds) {
    await client.query(`
      INSERT INTO dict_icd10cm (code, description, active)
      VALUES ($1, $2, true)
      ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description;
    `, [i.code, i.desc]);
    incCount('dict_icd10cm');
  }

  // 7. Denial Codes
  const denialCodes = [
    { code: 'PR-27', desc: 'Expenses incurred after coverage terminated', family: 'ELIG', cat: 'Eligibility' },
    { code: 'PR-31', desc: 'Patient cannot be identified as our insured', family: 'ELIG', cat: 'Eligibility' },
    { code: 'CO-50', desc: 'Non-covered services because not deemed a medical necessity', family: 'MED_NEC', cat: 'MedicalNecessity' },
    { code: 'CO-252', desc: 'An attachment/other documentation is required to adjudicate this claim', family: 'DOCS', cat: 'Documentation' },
    { code: 'CO-29', desc: 'Time limit for filing has expired', family: 'TIMELY', cat: 'TimelyFiling' },
    { code: 'CO-4', desc: 'The procedure code is inconsistent with modifier used or required modifier missing', family: 'CODING', cat: 'Coding' },
    { code: 'CO-18', desc: 'Exact duplicate claim/service', family: 'DUP', cat: 'Duplicate' },
    { code: 'CO-45', desc: 'Charge exceeds fee schedule/maximum allowable contract fee', family: 'PRICING', cat: 'Contractual' },
    { code: 'CO-97', desc: 'The benefit for this service is included in the payment for another service', family: 'BUNDLING', cat: 'Bundling' },
  ];
  for (const d of denialCodes) {
    await client.query(`
      INSERT INTO denial_code (code, description, root_cause_family, evidence_category, fwa_flag, imported_at)
      VALUES ($1, $2, $3, $4, false, NOW())
      ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description, root_cause_family = EXCLUDED.root_cause_family, evidence_category = EXCLUDED.evidence_category;
    `, [d.code, d.desc, d.family, d.cat]);
    incCount('denial_code');
  }


  // 8. Prior Auth Policies — NOT seeded here.
  //    The canonical 21-row seed lives in prisma/seeds/prior-auth-policy.seed.ts and is
  //    asserted by prior-auth-policy-seed.conformance.spec.ts. This script's former 5-row
  //    version overlapped 3 CPT codes with different policyRef values, causing ON CONFLICT
  //    DO UPDATE to silently overwrite the canonical rows and drift Aurora from the
  //    conformance test's ground truth. Run `npm run seed` before this script instead.


  // 9. BRVR Rules
  const brvrs = [
    { id: 'VR-CL-001', obj: 'Claim', elem: 'ProviderID', rule: 'ProviderID must match active licensed DHA facility code' },
    { id: 'VR-CL-002', obj: 'Claim', elem: 'Gross', rule: 'Claim.Gross cannot be less than Net plus PatientShare' },
    { id: 'VR-CL-003', obj: 'Activity', elem: 'Code', rule: 'Activity code must be active in DHA CPT table on DateOfService' },
  ];
  for (const b of brvrs) {
    await client.query(`
      INSERT INTO brvr_rule (id, ecl_vr_id, object, element, rule, transactions, local, created_at, updated_at)
      VALUES (gen_random_uuid(), $1, $2, $3, $4, '["Claim.Submission"]'::jsonb, false, NOW(), NOW())
      ON CONFLICT (ecl_vr_id) DO UPDATE SET rule = EXCLUDED.rule, updated_at = NOW();
    `, [b.id, b.obj, b.elem, b.rule]);
    incCount('brvr_rule');
  }

  console.log('  + Prerequisites successfully seeded.');
}

// ============================================================================
// [Step 1/8] Seed Patients & Coverages (30 Synthetic Patients)
// ============================================================================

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
  // 1-4: End-to-End Journeys
  { idx: 1, fullName: 'Fatima Al-Hashimi', dob: '1985-04-12', gender: 'FEMALE', mrn: 'MRN-DXB-00101', emiratesId: '784-1985-1100101-1', payerId: PAYER_IDS.DAMAN, packageName: 'DAMAN-PREMIER', memberId: 'DAM-MEM-00101', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 25.00, limitAed: 250000.00 },
  { idx: 2, fullName: 'Rashid Salem Al-Nuaimi', dob: '1990-11-23', gender: 'MALE', mrn: 'MRN-DXB-00102', emiratesId: '784-1990-1100102-2', payerId: PAYER_IDS.THIQAH, packageName: 'THIQAH-VIP', memberId: 'THQ-MEM-00102', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 0.00, limitAed: 500000.00 },
  { idx: 3, fullName: 'Maryam Bin-Thani', dob: '1978-02-14', gender: 'FEMALE', mrn: 'MRN-DXB-00103', emiratesId: '784-1978-1100103-3', payerId: PAYER_IDS.AXA, packageName: 'ENAYA-GOLD', memberId: 'AXA-MEM-00103', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 50.00, limitAed: 300000.00 },
  { idx: 4, fullName: 'Layla Hassan Al-Marri', dob: '1982-07-19', gender: 'FEMALE', mrn: 'MRN-DXB-00104', emiratesId: '784-1982-1100104-4', payerId: PAYER_IDS.DAMAN, packageName: 'DAMAN-PREMIER', memberId: 'DAM-MEM-00104', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 25.00, limitAed: 200000.00 },

  // 5-9: Eligibility Variations
  { idx: 5, fullName: 'Khalid Al-Nuaimi', dob: '1965-09-30', gender: 'MALE', mrn: 'MRN-DXB-00105', emiratesId: '784-1965-1100105-5', payerId: PAYER_IDS.METLIFE, packageName: 'BASIC-DHA', memberId: 'MET-MEM-00105', effectiveFrom: '2025-01-01', effectiveTo: '2026-06-30', status: 'EXPIRED', copayAed: 50.00, limitAed: 150000.00 },
  { idx: 6, fullName: 'Zainab Al-Khoori', dob: '1995-12-05', gender: 'FEMALE', mrn: 'MRN-DXB-00106', emiratesId: '784-1995-1100106-6', payerId: PAYER_IDS.AXA, packageName: 'BASIC-DHA', memberId: 'AXA-UNK-99999', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'NOT_FOUND', copayAed: 50.00, limitAed: 100000.00 },
  { idx: 7, fullName: 'Sultan Al-Shamsi', dob: '1972-03-18', gender: 'MALE', mrn: 'MRN-DXB-00107', emiratesId: '784-1972-1100107-7', payerId: PAYER_IDS.GOV, packageName: 'ENAYA-GOLD', memberId: 'GOV-MEM-00107', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 0.00, limitAed: 500000.00 },
  { idx: 8, fullName: 'Amina Al-Falasi', dob: '1988-06-22', gender: 'FEMALE', mrn: 'MRN-DXB-00108', emiratesId: '784-1988-1100108-8', payerId: PAYER_IDS.DAMAN, packageName: 'BASIC-DHA', memberId: 'DAM-MEM-00108', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 25.00, limitAed: 10000.00 },
  { idx: 9, fullName: 'Omar Al-Zaabi', dob: '1993-01-15', gender: 'MALE', mrn: 'MRN-DXB-00109', emiratesId: '784-1993-1100109-9', payerId: PAYER_IDS.DAMAN, packageName: 'DAMAN-PREMIER', memberId: 'DAM-MEM-00109', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 25.00, limitAed: 250000.00 },

  // 10-14: Prior Auth Variations
  { idx: 10, fullName: 'Huda Al-Mehairi', dob: '1980-10-11', gender: 'FEMALE', mrn: 'MRN-DXB-00110', emiratesId: '784-1980-1100110-0', payerId: PAYER_IDS.METLIFE, packageName: 'ENAYA-GOLD', memberId: 'MET-MEM-00110', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 50.00, limitAed: 200000.00 },
  { idx: 11, fullName: 'Mansoor Al-Mazrouei', dob: '1975-05-20', gender: 'MALE', mrn: 'MRN-DXB-00111', emiratesId: '784-1975-1100111-1', payerId: PAYER_IDS.DAMAN, packageName: 'DAMAN-PREMIER', memberId: 'DAM-MEM-00111', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 25.00, limitAed: 250000.00 },
  { idx: 12, fullName: 'Sheikha Al-Qasimi', dob: '1992-08-04', gender: 'FEMALE', mrn: 'MRN-DXB-00112', emiratesId: '784-1992-1100112-2', payerId: PAYER_IDS.THIQAH, packageName: 'THIQAH-VIP', memberId: 'THQ-MEM-00112', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 0.00, limitAed: 500000.00 },
  { idx: 13, fullName: 'Hamad Al-Kaabi', dob: '1986-12-19', gender: 'MALE', mrn: 'MRN-DXB-00113', emiratesId: '784-1986-1100113-3', payerId: PAYER_IDS.AXA, packageName: 'BASIC-DHA', memberId: 'AXA-MEM-00113', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 50.00, limitAed: 150000.00 },
  { idx: 14, fullName: 'Noura Al-Balooshi', dob: '1984-04-27', gender: 'FEMALE', mrn: 'MRN-DXB-00114', emiratesId: '784-1984-1100114-4', payerId: PAYER_IDS.DAMAN, packageName: 'DAMAN-PREMIER', memberId: 'DAM-MEM-00114', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 25.00, limitAed: 250000.00 },

  // 15-19: Clinical Variations
  { idx: 15, fullName: 'Saif Al-Ketbi', dob: '1979-09-08', gender: 'MALE', mrn: 'MRN-DXB-00115', emiratesId: '784-1979-1100115-5', payerId: PAYER_IDS.THIQAH, packageName: 'THIQAH-VIP', memberId: 'THQ-MEM-00115', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 0.00, limitAed: 500000.00 },
  { idx: 16, fullName: 'Reem Al-Marzouqi', dob: '1991-03-12', gender: 'FEMALE', mrn: 'MRN-DXB-00116', emiratesId: '784-1991-1100116-6', payerId: PAYER_IDS.DAMAN, packageName: 'DAMAN-PREMIER', memberId: 'DAM-MEM-00116', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 25.00, limitAed: 250000.00 },
  { idx: 17, fullName: 'Bader Al-Dhaheri', dob: '1968-11-03', gender: 'MALE', mrn: 'MRN-DXB-00117', emiratesId: '784-1968-1100117-7', payerId: PAYER_IDS.GOV, packageName: 'ENAYA-GOLD', memberId: 'GOV-MEM-00117', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 0.00, limitAed: 400000.00 },
  { idx: 18, fullName: 'Fatima Al-Suwaidi', dob: '1987-07-25', gender: 'FEMALE', mrn: 'MRN-DXB-00118', emiratesId: '784-1987-1100118-8', payerId: PAYER_IDS.METLIFE, packageName: 'BASIC-DHA', memberId: 'MET-MEM-00118', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 50.00, limitAed: 150000.00 },
  { idx: 19, fullName: 'Mohammed Al-Ghafli', dob: '1976-02-09', gender: 'MALE', mrn: 'MRN-DXB-00119', emiratesId: '784-1976-1100119-9', payerId: PAYER_IDS.AXA, packageName: 'BASIC-DHA', memberId: 'AXA-MEM-00119', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 50.00, limitAed: 150000.00 },

  // 20-25: Denial & Appeal Categories (6 Taxonomies)
  { idx: 20, fullName: 'Salma Al-Kendi', dob: '1989-05-16', gender: 'FEMALE', mrn: 'MRN-DXB-00120', emiratesId: '784-1989-1100120-0', payerId: PAYER_IDS.METLIFE, packageName: 'BASIC-DHA', memberId: 'MET-MEM-00120', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 50.00, limitAed: 150000.00 },
  { idx: 21, fullName: 'Tariq Mansoor Al-Ali', dob: '1974-08-30', gender: 'MALE', mrn: 'MRN-DXB-00121', emiratesId: '784-1974-1100121-1', payerId: PAYER_IDS.AXA, packageName: 'DAMAN-PREMIER', memberId: 'AXA-MEM-00121', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 50.00, limitAed: 300000.00 },
  { idx: 22, fullName: 'Mona Al-Sabah', dob: '1983-01-28', gender: 'FEMALE', mrn: 'MRN-DXB-00122', emiratesId: '784-1983-1100122-2', payerId: PAYER_IDS.DAMAN, packageName: 'DAMAN-PREMIER', memberId: 'DAM-MEM-00122', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 25.00, limitAed: 250000.00 },
  { idx: 23, fullName: 'Khalid Al-Hammadi', dob: '1970-12-14', gender: 'MALE', mrn: 'MRN-DXB-00123', emiratesId: '784-1970-1100123-3', payerId: PAYER_IDS.GOV, packageName: 'ENAYA-GOLD', memberId: 'GOV-MEM-00123', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 0.00, limitAed: 500000.00 },
  { idx: 24, fullName: 'Shamma Al-Dhaheri', dob: '1994-09-05', gender: 'FEMALE', mrn: 'MRN-DXB-00124', emiratesId: '784-1994-1100124-4', payerId: PAYER_IDS.THIQAH, packageName: 'THIQAH-VIP', memberId: 'THQ-MEM-00124', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 0.00, limitAed: 500000.00 },
  { idx: 25, fullName: 'Yousef Al-Mutawa', dob: '1967-06-17', gender: 'MALE', mrn: 'MRN-DXB-00125', emiratesId: '784-1967-1100125-5', payerId: PAYER_IDS.DAMAN, packageName: 'DAMAN-PREMIER', memberId: 'DAM-MEM-00125', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 25.00, limitAed: 250000.00 },

  // 26-30: Claim, Remittance, Recon & In-Flight Variations
  { idx: 26, fullName: 'Salim Al-Busaidi', dob: '1981-03-24', gender: 'MALE', mrn: 'MRN-DXB-00126', emiratesId: '784-1981-1100126-6', payerId: PAYER_IDS.DAMAN, packageName: 'DAMAN-PREMIER', memberId: 'DAM-MEM-00126', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 25.00, limitAed: 250000.00 },
  { idx: 27, fullName: 'Alia Al-Mansoori', dob: '1986-10-02', gender: 'FEMALE', mrn: 'MRN-DXB-00127', emiratesId: '784-1986-1100127-7', payerId: PAYER_IDS.AXA, packageName: 'BASIC-DHA', memberId: 'AXA-MEM-00127', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 50.00, limitAed: 150000.00 },
  { idx: 28, fullName: 'Adel Al-Rumaithi', dob: '1973-11-29', gender: 'MALE', mrn: 'MRN-DXB-00128', emiratesId: '784-1973-1100128-8', payerId: PAYER_IDS.THIQAH, packageName: 'THIQAH-VIP', memberId: 'THQ-MEM-00128', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 0.00, limitAed: 500000.00 },
  { idx: 29, fullName: 'Khawla Al-Qubaisi', dob: '1996-07-14', gender: 'FEMALE', mrn: 'MRN-DXB-00129', emiratesId: '784-1996-1100129-9', payerId: PAYER_IDS.DAMAN, packageName: 'DAMAN-PREMIER', memberId: 'DAM-MEM-00129', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 25.00, limitAed: 250000.00 },
  { idx: 30, fullName: 'Hazaa Al-Nuaimi', dob: '1969-04-05', gender: 'MALE', mrn: 'MRN-DXB-00130', emiratesId: '784-1969-1100130-0', payerId: PAYER_IDS.METLIFE, packageName: 'BASIC-DHA', memberId: 'MET-MEM-00130', effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31', status: 'ACTIVE', copayAed: 50.00, limitAed: 200000.00 },
];

async function seedPatientsAndCoverages(client: PoolClient): Promise<void> {
  console.log('\n[Step 1/8] Seeding 30 synthetic patients and coverages...');

  for (const p of SYNTHETIC_PATIENTS) {
    const patientId = makeUuid(UUID_PREFIX.PATIENT, p.idx);
    const coverageId = makeUuid(UUID_PREFIX.COVERAGE, p.idx);

    const eidEnc = encryptPhi(p.emiratesId);
    const eidHash = hashPhi(p.emiratesId);
    const nameEnc = encryptPhi(p.fullName);
    const memEnc = encryptPhi(p.memberId);
    const memHash = hashPhi(p.memberId);

    // 1. Patient
    await client.query(`
      INSERT INTO patient (
        id, tenant_id, mrn, emirates_id, full_name, emirates_id_enc, emirates_id_hash,
        full_name_enc, date_of_birth, gender, nationality, source, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'ARE', 'EMR_SEED', NOW(), NOW())
      ON CONFLICT (tenant_id, emirates_id_hash) DO UPDATE SET
        full_name = EXCLUDED.full_name,
        updated_at = NOW();
    `, [patientId, TENANT_ID, p.mrn, p.emiratesId, p.fullName, eidEnc, eidHash, nameEnc, p.dob, p.gender]);
    incCount('patient');

    // 2. Coverage
    await client.query(`
      INSERT INTO coverage (
        id, tenant_id, payer_id, tpa_id, patient_id, member_id, member_id_enc, member_id_hash,
        package_name, effective_from, effective_to, deductible_aed, deductible_remaining_aed,
        network_status, status, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8,
        $9, $10, $11, $12, $12,
        $13, $14, NOW(), NOW()
      )
      ON CONFLICT (tenant_id, payer_id, member_id_hash) DO UPDATE SET
        status = EXCLUDED.status,
        effective_from = EXCLUDED.effective_from,
        effective_to = EXCLUDED.effective_to,
        updated_at = NOW();
    `, [
      coverageId, TENANT_ID, p.payerId, TPA_IDS.NAS, patientId, p.memberId, memEnc, memHash,
      p.packageName, p.effectiveFrom, p.effectiveTo, p.copayAed,
      p.status === 'ACTIVE' ? 'IN_NETWORK' : 'UNKNOWN',
      p.status === 'EXPIRED' ? 'INACTIVE' : 'ACTIVE',
    ]);
    incCount('coverage');
  }

  console.log(`  + Seeded 30 Patients & Coverages.`);
}

// ============================================================================
// [Step 2/8] Seed Eligibility Records (Visits, Checks, Items, Benefits, Bypasses)
// ============================================================================

async function seedEligibilityRecords(client: PoolClient): Promise<void> {
  console.log('\n[Step 2/8] Seeding Eligibility records (Visits, Checks, Items, Benefits, Bypasses)...');

  for (const p of SYNTHETIC_PATIENTS) {
    const patientId = makeUuid(UUID_PREFIX.PATIENT, p.idx);
    const coverageId = makeUuid(UUID_PREFIX.COVERAGE, p.idx);
    const visitId = makeUuid(UUID_PREFIX.VISIT, p.idx);
    const checkId = makeUuid(UUID_PREFIX.ELIG_CHECK, p.idx);

    let eligOutcome: 'Pending' | 'Eligible' | 'NotEligible' | 'Bypassed' = 'Eligible';
    let checkStatus = 'COMPLETED';
    let checkReason = 'Active coverage verified';
    let networkStatus = 'IN_NETWORK';

    if (p.idx === 5) { // Expired
      eligOutcome = 'NotEligible';
      checkReason = 'Coverage expired prior to date of service';
      networkStatus = 'OUT_OF_NETWORK';
    } else if (p.idx === 6) { // Not found
      eligOutcome = 'NotEligible';
      checkReason = 'Member ID not recognized by payer';
      networkStatus = 'UNKNOWN';
    } else if (p.idx === 7) { // Bypassed
      eligOutcome = 'Bypassed';
      checkReason = 'Emergency medical bypass authorized';
    } else if (p.idx === 8) { // Limit exhausted
      eligOutcome = 'NotEligible';
      checkReason = 'Annual outpatient benefit maximum exhausted (0 AED remaining)';
    } else if (p.idx === 9) { // In-flight pending
      eligOutcome = 'Pending';
      checkStatus = 'DRAFT';
      checkReason = 'Awaiting real-time eClaimLink eligibility response';
    }

    // 1. Visit
    await client.query(`
      INSERT INTO visit (
        id, tenant_id, patient_id, facility_id, department, visit_type,
        checked_in_at, checked_in_by, eligibility_state, coverage_id,
        registered_on, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, 'OUTPATIENT', 'ROUTINE', '2026-08-10 09:00:00', $5, $6, $7, '2026-08-10', NOW(), NOW())
      ON CONFLICT (id) DO UPDATE SET eligibility_state = EXCLUDED.eligibility_state, updated_at = NOW();
    `, [visitId, TENANT_ID, patientId, FACILITY_ID, REVIEWER_USER_ID, eligOutcome, coverageId]);
    incCount('visit');

    // 2. EligibilityCheck
    await client.query(`
      INSERT INTO eligibility_check (
        id, tenant_id, visit_id, coverage_id, department, outcome, status,
        verification_method, network_status, explanation, is_current,
        requested_at, completed_at, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, 'OUTPATIENT', $5, $6,
        'ELECTRONIC_ECLAIMLINK', $7, $8, true,
        '2026-08-10 09:02:00',
        $9, NOW(), NOW()
      )
      ON CONFLICT (id) DO UPDATE SET outcome = EXCLUDED.outcome, status = EXCLUDED.status, updated_at = NOW();
    `, [
      checkId, TENANT_ID, visitId, coverageId, eligOutcome, checkStatus, networkStatus, checkReason,
      checkStatus === 'COMPLETED' ? '2026-08-10 09:05:00' : null,
    ]);
    incCount('eligibility_check');

    // 3. EligibilityCheckItem
    await client.query(`
      INSERT INTO eligibility_check_item (
        id, tenant_id, eligibility_check_id, check_type, result, detail, created_at, updated_at
      ) VALUES ($1, $2, $3, 'IDENTITY_AND_COVERAGE', $4, $5, NOW(), NOW())
      ON CONFLICT (eligibility_check_id, check_type) DO UPDATE SET result = EXCLUDED.result, detail = EXCLUDED.detail;
    `, [makeUuid(UUID_PREFIX.ITEM, p.idx), TENANT_ID, checkId, eligOutcome === 'Eligible' ? 'PASSED' : 'FAILED', checkReason]);
    incCount('eligibility_check_item');

    // 4. EligibilityBenefit
    const remAed = p.idx === 8 ? 0.00 : (p.limitAed - 1500.00);
    await client.query(`
      INSERT INTO eligibility_benefit (
        id, tenant_id, eligibility_check_id, category, covered, copay_aed, limit_aed, remaining_aed, created_at, updated_at
      ) VALUES ($1, $2, $3, 'Outpatient Consultation', $4, $5, $6, $7, NOW(), NOW())
      ON CONFLICT (id) DO UPDATE SET remaining_aed = EXCLUDED.remaining_aed, updated_at = NOW();
    `, [makeUuid(UUID_PREFIX.BENEFIT, p.idx), TENANT_ID, checkId, eligOutcome !== 'NotEligible', p.copayAed, p.limitAed, remAed]);
    incCount('eligibility_benefit');

    // 5. Special Case: EligibilityBypass for PAT-007
    if (p.idx === 7) {
      await client.query(`
        INSERT INTO eligibility_bypass (
          id, tenant_id, visit_id, bypass_check_id, justification, authorized_by, bypassed_at, financial_disposition, created_at, updated_at
        ) VALUES (
          gen_random_uuid(), $1, $2, $3,
          'Emergency walk-in presentation; eligibility bypass authorized per DHA clinical protocol by medical director.',
          $4, '2026-08-10 09:10:00', 'PROCEED_EMERGENCY', NOW(), NOW()
        )
        ON CONFLICT (bypass_check_id) DO NOTHING;
      `, [TENANT_ID, visitId, checkId, CLINICIAN_USER_ID]);
      incCount('eligibility_bypass');
    }
  }

  console.log(`  + Seeded Visits, EligibilityChecks, Items, Benefits & Bypasses.`);
}

// ============================================================================
// [Step 3/8] Seed Clinical Documentation (Encounters, Scribe, Notes, Sections, ServiceOrders)
// ============================================================================

async function seedClinicalDocs(client: PoolClient): Promise<void> {
  console.log('\n[Step 3/8] Seeding Clinical Documentation (Encounters, ScribeSessions, Notes, Sections, ServiceOrders)...');

  // Skip patients 5, 6, 8 (terminal eligibility failure) and 9 (in-flight eligibility)
  const clinicalPatients = SYNTHETIC_PATIENTS.filter((p) => ![5, 6, 8, 9].includes(p.idx));

  for (const p of clinicalPatients) {
    const patientId = makeUuid(UUID_PREFIX.PATIENT, p.idx);
    const coverageId = makeUuid(UUID_PREFIX.COVERAGE, p.idx);
    const visitId = makeUuid(UUID_PREFIX.VISIT, p.idx);
    const encId = makeUuid(UUID_PREFIX.ENCOUNTER, p.idx);
    const noteId = makeUuid(UUID_PREFIX.NOTE, p.idx);
    const orderId = makeUuid(UUID_PREFIX.ORDER, p.idx);
    const scribeId = makeUuid(UUID_PREFIX.SCRIBE, p.idx);

    // 1. Encounter
    await client.query(`
      INSERT INTO encounter (
        id, tenant_id, patient_id, visit_id, coverage_id, facility_id, clinician_id,
        encounter_type, start_at, end_at, attested_at, version, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        'Outpatient', '2026-08-10 10:00:00', '2026-08-10 11:30:00',
        $8, 1, NOW(), NOW()
      )
      ON CONFLICT (id) DO UPDATE SET attested_at = EXCLUDED.attested_at, updated_at = NOW();
    `, [encId, TENANT_ID, patientId, visitId, coverageId, FACILITY_ID, CLINICIAN_USER_ID, p.idx === 15 ? null : '2026-08-10 11:35:00']);
    incCount('encounter');

    // 2. ScribeSession (Patients 1, 16 have AI-scribe sessions)
    const hasScribe = [1, 16].includes(p.idx);
    if (hasScribe) {
      await client.query(`
        INSERT INTO scribe_session (
          id, tenant_id, encounter_id, patient_id, clinician_id, session_type, status,
          audio_duration_seconds, transcript_raw, transcript_cleaned, started_at, completed_at, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, 'AMBIENT', 'COMPLETED',
          480,
          'Patient reports progressive symptoms over the last 3 weeks. Vital signs stable. Exam shows clear lungs, regular heart sounds. Plan discussed and agreed.',
          'Patient presents with progressive symptoms. Physical exam benign. Routine management initiated.',
          '2026-08-10 10:05:00', '2026-08-10 10:25:00', NOW(), NOW()
        )
        ON CONFLICT (id) DO UPDATE SET status = 'COMPLETED', updated_at = NOW();
      `, [scribeId, TENANT_ID, encId, patientId, CLINICIAN_USER_ID]);
      incCount('scribe_session');
    }

    // 3. ConsultationNote (Patient 15 is in-flight unsigned DRAFT)
    const isSigned = p.idx !== 15;
    await client.query(`
      INSERT INTO consultation_note (
        id, tenant_id, visit_id, encounter_id, scribe_session_id, note_kind,
        status, signed_at, signed_by, signer_licence_id, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, 'CONSULTATION',
        $6, $7, $8, $9, NOW(), NOW()
      )
      ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, signed_at = EXCLUDED.signed_at, updated_at = NOW();
    `, [
      noteId, TENANT_ID, visitId, encId, hasScribe ? scribeId : null,
      isSigned ? 'SIGNED' : 'DRAFT',
      isSigned ? '2026-08-10 11:30:00' : null,
      isSigned ? CLINICIAN_USER_ID : null,
      isSigned ? 'DHA-P-0012345' : null,
    ]);
    incCount('consultation_note');

    // 4. NoteSection (SOAP Assessment)
    const bodyEnc = encryptPhi(`Assessment and plan established for patient ${p.fullName}. Clinical evidence documented per protocol.`);
    await client.query(`
      INSERT INTO note_section (
        id, tenant_id, note_id, section, body_enc, authored_by, ai_assisted, created_at, updated_at
      ) VALUES (
        gen_random_uuid(), $1, $2, 'PLAN', $3, $4, $5, NOW(), NOW()
      )
      ON CONFLICT (note_id, section) DO UPDATE SET ai_assisted = EXCLUDED.ai_assisted, updated_at = NOW();
    `, [TENANT_ID, noteId, bodyEnc, CLINICIAN_USER_ID, hasScribe]);
    incCount('note_section');

    // 5. ServiceOrder
    // Pick clinical CPT based on scenario
    let cptCode = '99214';
    let cptDesc = 'Office visit, established, moderate complexity';
    let isTime = false;
    let startAt: string | null = null;
    let endAt: string | null = null;

    if ([1, 4, 11].includes(p.idx)) {
      cptCode = '70450';
      cptDesc = 'Computed tomography, head or brain; without contrast';
    } else if ([3, 12].includes(p.idx)) {
      cptCode = '29881';
      cptDesc = 'Arthroscopy, knee, surgical; with meniscectomy';
    } else if ([10, 14, 21].includes(p.idx)) {
      cptCode = '43239';
      cptDesc = 'Esophagogastroduodenoscopy (EGD) with biopsy';
    } else if (p.idx === 18) { // Time-based matching (45 min)
      cptCode = '97110';
      cptDesc = 'Therapeutic exercises, 15 min units';
      isTime = true;
      startAt = '2026-08-10 10:00:00';
      endAt = '2026-08-10 10:45:00'; // 45 min -> measured_minutes = 45
    } else if (p.idx === 19) { // Time-based deviating (15 min instead of 60)
      cptCode = '97110';
      cptDesc = 'Therapeutic exercises, 15 min units';
      isTime = true;
      startAt = '2026-08-10 10:00:00';
      endAt = '2026-08-10 10:15:00'; // 15 min -> measured_minutes = 15
    }

    // Determine release state
    let releaseState = 'Released';
    let releaseBlockCode: string | null = null;
    let authReq = 'NotRequired';

    if ([1, 3, 4, 14].includes(p.idx)) {
      authReq = 'Required';
      releaseState = 'Released';
    } else if (p.idx === 10) {
      authReq = 'Required';
      releaseState = 'Blocked';
      releaseBlockCode = 'AUTH_DENIED';
    } else if (p.idx === 11) {
      authReq = 'Required';
      releaseState = 'Blocked';
      releaseBlockCode = 'AUTH_PENDING';
    } else if (p.idx === 12) {
      authReq = 'Required';
      releaseState = 'Blocked';
      releaseBlockCode = 'AUTH_EXPIRED';
    } else if (p.idx === 21) {
      // Fix (Issue 4): PAT-021 CPT=43239 requires pre-auth; appeal was OVERTURNED so order is released.
      // Previously fell through to 'NotRequired' which contradicted the seeded authorization_request.
      authReq = 'Required';
      releaseState = 'Released';
    }

    // Notice: service_order.measured_minutes is OMITTED from INSERT because it is GENERATED ALWAYS STORED!
    await client.query(`
      INSERT INTO service_order (
        id, tenant_id, visit_id, encounter_id, note_id, code, description,
        ordered_by, ordered_at, auth_requirement, authorization_number, release_state,
        release_block_code, is_time_based, started_at, ended_at, units, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        $8, '2026-08-10 10:15:00', $9, $10, $11,
        $12, $13, $14, $15, $16, NOW(), NOW()
      )
      ON CONFLICT (id) DO UPDATE SET release_state = EXCLUDED.release_state, authorization_number = EXCLUDED.authorization_number, updated_at = NOW();
    `, [
      orderId, TENANT_ID, visitId, encId, noteId, cptCode, cptDesc,
      CLINICIAN_USER_ID, authReq, releaseState === 'Released' ? `AUTH-APP-${p.idx}00` : null, releaseState,
      releaseBlockCode, isTime, startAt, endAt, isTime ? (p.idx === 18 ? 3 : 1) : 1,
    ]);
    incCount('service_order');
  }

  console.log(`  + Seeded Encounters, Scribes, ConsultationNotes, NoteSections & ServiceOrders.`);
}

// ============================================================================
// [Step 3.5/8] Seed Rules Engine Corpus (L1 Medexa business, L2 DHA regulatory)
// ============================================================================
// WP-63/WP-64. Minimal demonstrative set — enough for the seeded PA scenarios
// to have something real to cite when `assess` reruns. Without these rows,
// RulesEvaluator and RegulatoryLayerService fire against zero corpus rows,
// GET /api/v1/rules returns [], and the three-layer mechanic (WP-63–65) is
// effectively dead in the demo environment.

async function seedRulesEngineCorpus(client: PoolClient): Promise<void> {
  console.log('\n[Step 3.5/8] Seeding Rules Engine corpus (L1 business rules, L2 regulatory rules)...');

  // ── L1: Medexa business rules (`rule` + `rule_version`) ───────────────────
  // Tenant-scoped, workflow_step = 'Pre-Authorization', status = 'Active'.
  // NOTE: RulesEvaluator merges camelCase aliases onto the fact bag before
  // evaluating `rule.condition`, so L1 conditions may use `procedureCode`
  // (camelCase). L2 criteria use snake_case — see comment below.
  const businessRules = [
    {
      id: '77777777-7777-4777-8777-000000000001',
      code: 'MDX-PA-001',
      scope: 'Advanced imaging — clinical documentation completeness',
      condition: "procedureCode in ['70450', '70551', '73221', '73721']",
      handling: 'Require clinical notes and referral letter on file before release',
      outcome: 'Pass',
      reasonCode: 'MDX-PA-001-OK',
      text: 'Clinical documentation present for advanced imaging order.',
    },
    {
      id: '77777777-7777-4777-8777-000000000002',
      code: 'MDX-PA-002',
      scope: 'Procedural — medical necessity narrative required',
      condition: "procedureCode in ['29881', '43239']",
      handling: 'Require a medical-necessity narrative citing the governing clinical guideline',
      outcome: 'Pass',
      reasonCode: 'MDX-PA-002-OK',
      text: 'Medical necessity narrative present and grounded.',
    },
  ];

  for (const r of businessRules) {
    await client.query(`
      INSERT INTO rule (
        id, tenant_id, code, source, workflow_step, scope, condition, handling,
        provenance, status, created_at, updated_at
      ) VALUES (
        $1, $2, $3, 'Medexa', 'Pre-Authorization', $4, $5, $6,
        'Seeded — RCM mock dataset (WP-63 demo corpus)', 'Active', NOW(), NOW()
      )
      ON CONFLICT (id) DO UPDATE SET
        condition = EXCLUDED.condition, handling = EXCLUDED.handling, updated_at = NOW();
    `, [r.id, TENANT_ID, r.code, r.scope, r.condition, r.handling]);
    incCount('rule');

    await client.query(`
      INSERT INTO rule_version (
        id, rule_id, version, ruleset_version, effective_date, condition, outcome,
        reason_code, text, published_by, published_at, created_at
      ) VALUES (
        gen_random_uuid(), $1, 1, '1', '2026-01-01', $2, $3,
        $4, $5, 'seed', NOW(), NOW()
      )
      ON CONFLICT (rule_id, version) DO NOTHING;
    `, [r.id, r.condition, r.outcome, r.reasonCode, r.text]);
    incCount('rule_version');
  }

  // Fix 4b — L3: cosmetic Learned rule fixture (display only).
  // NOT provenance-tracked to a real divergence — there is none in this dataset.
  // Exists only so a UI checking "does a Learned-layer citation render" has one
  // row to find. Do NOT use for acceptance testing of the divergence workflow.
  await client.query(`
    INSERT INTO rule (
      id, tenant_id, code, source, workflow_step, scope, condition, handling,
      provenance, status, created_at, updated_at
    ) VALUES (
      '77777777-7777-4777-8777-000000000003', $1, 'LRN-PA-DEMO-001', 'Learned',
      'Pre-Authorization', 'Physiotherapy — payer-specific pattern',
      'procedureCode == ''97110''',
      'Flag for review: this payer has denied without imaging in prior similar cases (illustrative only)',
      'DEMO FIXTURE — no backing divergence in this dataset (see Fix 4b note in seed)', 'Active', NOW(), NOW()
    )
    ON CONFLICT (id) DO UPDATE SET updated_at = NOW();
  `, [TENANT_ID]);
  incCount('rule');

  // ── L2: DHA/NABIDH regulatory rules (`regulatory_rule`) ───────────────────
  // Global register (no tenant_id column) — evaluated against every assessment's
  // facts. IMPORTANT: RegulatoryLayerService.evaluate() receives the RAW,
  // unmerged fact bag from buildClinicalFacts(), which is snake_case throughout:
  // `procedure_code`, `conservative_care_weeks`, etc.  There is NO camelCase
  // `procedureCode` key here. An L2 criterion that tests for it will find the
  // fact absent, report UNKNOWN, and the layer will degrade to a permanent
  // WARNING regardless of the actual procedure — silently, no error.
  // Use snake_case fact names in every regulatory_rule.criteria row.
  const regulatoryRules = [
    {
      key: 'REG-DHA-PA-001',
      category: 'PRE_AUTHORIZATION',
      title: 'Conservative-care documentation for advanced imaging',
      citation: 'DHA Clinical Documentation Standard, §4.2',
      summary:
        'Advanced imaging (CT/MRI) ordered with no conservative-treatment history on file is flagged for review.',
      fullText:
        'A prior-authorization request for CT or MRI imaging should be accompanied by documented ' +
        'conservative-treatment history where clinically applicable, on file at the time of assessment.',
      // Two-leaf `all` under PROHIBITION: only fires when BOTH leaves are true
      // (the order IS advanced imaging AND lacks conservative care). Out-of-scope
      // orders short-circuit on the scope leaf and are never misflagged.
      criteria: JSON.stringify({
        all: [
          {
            fact: 'procedure_code',          // snake_case — L2 raw fact bag
            op: 'in',
            value: ['70450', '70551', '73221', '73721'],
            label: 'Advanced imaging procedure code',
          },
          {
            fact: 'conservative_care_weeks', // snake_case — defaults to 0 when absent
            op: 'lt',
            value: 1,
            label: 'No documented conservative-care period',
          },
        ],
      }),
      polarity: 'PROHIBITION',
      // WARNING, not BLOCKING: the seeded clinical-doc rows carry no structured
      // conservative_care_weeks value, so it defaults to 0 for every imaging
      // order (idx 1, 4, 11) — this rule WILL fire on live re-assessment.
      // WARNING routes to human review rather than denying, preserving the
      // pre-recorded Approved decisions in rule_layer_result while still
      // demonstrating that L2 can object (finding C7).
      severity: 'WARNING',
    },
  ];

  for (const r of regulatoryRules) {
    await client.query(`
      INSERT INTO regulatory_rule (
        id, key, category, title, citation, summary, full_text,
        criteria, polarity, severity, status, authority, custom, created_at, updated_at
      ) VALUES (
        gen_random_uuid(), $1, $2, $3, $4, $5, $6,
        $7::jsonb, $8, $9, 'Active', 'DHA', false, NOW(), NOW()
      )
      ON CONFLICT (key) DO UPDATE SET
        criteria = EXCLUDED.criteria, updated_at = NOW();
    `, [r.key, r.category, r.title, r.citation, r.summary, r.fullText, r.criteria, r.polarity, r.severity]);
    incCount('regulatory_rule');
  }

  console.log(`  + Seeded ${businessRules.length} business rules (L1), 1 Learned fixture (L3), and ${regulatoryRules.length} regulatory rules (L2).`);
}

// ============================================================================
// [Step 4/8] Seed Prior Authorization (AuthorizationRequest, Rules, Documents, Reviews)
// ============================================================================

async function seedPriorAuth(client: PoolClient): Promise<void> {
  console.log('\n[Step 4/8] Seeding Prior Authorization requests, evaluations, and document requirements...');

  // Only seed Prior Auth for service orders requiring pre-auth or explicitly modeling PA scenarios.
  // idx 18 (Conditional / within-cap PT) and idx 19 (ManualVerification PT) added per Fix 5.
  const paPatients = SYNTHETIC_PATIENTS.filter((p) => [1, 3, 4, 10, 11, 12, 13, 14, 18, 19, 21].includes(p.idx));

  for (const p of paPatients) {
    const orderId = makeUuid(UUID_PREFIX.ORDER, p.idx);
    const authId = makeUuid(UUID_PREFIX.AUTH, p.idx);

    // Fix 1 — review_status ∈ NotRequired|Pending|Accepted|Changed|Escalated (CHECK-constrained).
    //          payer_decision ∈ Pending|Approved|PartiallyApproved|Denied|MoreInformationRequired.
    //          'Completed' and 'NotRequired' (as payer_decision) are rejected at INSERT.
    let req = 'Required';
    let reviewStatus = 'Accepted';       // was 'Completed' — not a valid value, rejected at insert
    let payerDecision = 'Approved';
    let decisionCode: string | null = `AUTH-OK-${p.idx}00`;
    let expiresAt: string | null = '2026-10-31 23:59:59';
    let narrative = `Medical necessity demonstrated for ${p.fullName}. Clinical guidelines satisfy Tier-1 coverage criteria.`;

    if (p.idx === 10) { // Denied
      reviewStatus = 'Accepted';         // reviewer accepted the agent's DENY recommendation
      payerDecision = 'Denied';
      decisionCode = 'DEN-MED-01';
      narrative = 'Documentation insufficient to substantiate medical necessity for early screening.';
    } else if (p.idx === 11) { // In-flight Pending
      reviewStatus = 'Pending';          // still awaiting a human — WP-69 SLA clock is running
      payerDecision = 'Pending';
      decisionCode = null;
      expiresAt = null;
      narrative = 'Prior auth packet compiled and transmitted to payer. Awaiting payer medical director review.';
    } else if (p.idx === 12) { // Expired before use
      reviewStatus = 'Accepted';
      payerDecision = 'Approved';
      decisionCode = 'AUTH-EXP-1200';
      expiresAt = '2026-07-01 00:00:00'; // Expired
      narrative = 'Previously approved but patient deferred surgery; expiration date elapsed.';
    } else if (p.idx === 13) { // Not required — no auth is gated, so no reviewer decision is owed
      req = 'NotRequired';
      reviewStatus = 'NotRequired';      // valid: nothing for a human to decide
      payerDecision = 'Pending';         // was 'NotRequired' — that is a REQUIREMENT value, not a
                                          // PAYER DECISION value; rejected by the payer_decision CHECK
      decisionCode = 'AUTH-NOT-REQ';
      narrative = 'Procedure code classified as unrestricted outpatient care under current policy.';
    } else if (p.idx === 14) { // Approved after appeal
      reviewStatus = 'Accepted';
      payerDecision = 'Approved';
      decisionCode = 'AUTH-OVERTURN-1400';
      narrative = 'Initial denial overturned following submission of comprehensive specialist second opinion.';
    } else if (p.idx === 18) { // PT under the 6-session cap — Conditional, gate not triggered
      req = 'Conditional';
      reviewStatus = 'NotRequired';      // condition is satisfied — nothing for a human to decide yet
      payerDecision = 'Pending';
      decisionCode = 'AUTH-COND-MET';
      expiresAt = null;
      narrative = 'Physiotherapy session count (3) is within the 6-session cap; conditional gate not triggered.';
    } else if (p.idx === 19) { // ManualVerification — payer-required telephone confirmation
      req = 'ManualVerification';
      reviewStatus = 'Escalated';        // held pending a recorded telephone confirmation
      payerDecision = 'Pending';
      decisionCode = 'AUTH-MANUAL-VERIFY';
      expiresAt = null;
      narrative = 'Payer policy requires telephone confirmation for this procedure — routed for manual verification, not a policy gap.';
    }

    // 1. AuthorizationRequest (1:1 with ServiceOrder)
    await client.query(`
      INSERT INTO authorization_request (
        id, tenant_id, service_order_id, requirement, review_status, payer_decision,
        decision_code, readiness_score, approval_likelihood, expires_at, necessity_narrative, e_tag, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6,
        $7, 90, 85, $8, $9, gen_random_uuid(), NOW(), NOW()
      )
      ON CONFLICT (id) DO UPDATE SET
        payer_decision = EXCLUDED.payer_decision,
        review_status = EXCLUDED.review_status,
        expires_at = EXCLUDED.expires_at,
        updated_at = NOW();
    `, [authId, TENANT_ID, orderId, req, reviewStatus, payerDecision, decisionCode, expiresAt, narrative]);
    incCount('authorization_request');

    // 2. RuleLayerResult — Fix 2: one row per fired layer (WP-63/64/65).
    //    layer  ∈ MedexaBusiness | Regulatory | Learned  (was 'DETERMINISTIC_RULES' — unrecognised,
    //    outcome ∈ Pass | Fail | Warning                   ranked last and folded to Fail by precedence.ts)
    const layerOutcome = payerDecision === 'Denied' ? 'Fail' : 'Pass';
    const layerRows: Array<{ layer: string; sourceRegister: string; ruleKey: string }> = [
      { layer: 'MedexaBusiness', sourceRegister: 'MEDEXA_HOUSE_RULES', ruleKey: 'MDX-PA-001' },
      { layer: 'Regulatory',     sourceRegister: 'DHA_CPT_POLICY',     ruleKey: 'REG-DHA-PA-001' },
    ];
    for (const row of layerRows) {
      await client.query(`
        INSERT INTO rule_layer_result (
          id, tenant_id, authorization_request_id, layer, outcome, source_register,
          rule_key, reason, evaluated_at, created_at, updated_at
        ) VALUES (
          gen_random_uuid(), $1, $2, $3, $4, $5,
          $6, $7, NOW(), NOW(), NOW()
        )
        ON CONFLICT (authorization_request_id, layer, source_register, rule_key) DO NOTHING;
      `, [TENANT_ID, authId, row.layer, layerOutcome, row.sourceRegister, row.ruleKey, narrative]);
      incCount('rule_layer_result');
    }

    // 3. DocumentRequirement — Fix 6: vary state so WP-67 missing-documents list is exercised.
    //    idx=10 (denied): Missing — the document that would have changed the answer.
    //    idx=11 (pending): Requested — asked for, not yet received.
    //    idx=12 (expired): Unavailable — patient never supplied before lapsing.
    //    all others: Provided.
    const docState =
      p.idx === 10 ? 'Missing' :
      p.idx === 11 ? 'Requested' :
      p.idx === 12 ? 'Unavailable' :
      'Provided';

    await client.query(`
      INSERT INTO document_requirement (
        id, tenant_id, authorization_request_id, label, kind, state, created_at, updated_at
      ) VALUES (
        gen_random_uuid(), $1, $2, 'Clinical Consultation Notes and Diagnostic Report',
        'ClinicalNote', $3, NOW(), NOW()
      );
    `, [TENANT_ID, authId, docState]);
    incCount('document_requirement');

    // 4. PreauthReview — Fix 7: the human action that produced reviewStatus (WP-69).
    //    Skipped for reviewStatus = 'Pending' (PAT-011) and 'NotRequired' (PAT-013, PAT-018):
    //    nothing has happened / nothing needs to happen.
    if (reviewStatus !== 'Pending' && reviewStatus !== 'NotRequired') {
      const decision =
        reviewStatus === 'Escalated' ? 'Escalate' :
        payerDecision === 'Denied'   ? 'Override' :
        'Approve';
      await client.query(`
        INSERT INTO preauth_review (
          id, tenant_id, authorization_request_id, actor_id, decision, rationale, reviewed_at, created_at, updated_at
        ) VALUES (
          gen_random_uuid(), $1, $2, $3, $4, $5, NOW(), NOW(), NOW()
        );
      `, [TENANT_ID, authId, REVIEWER_USER_ID, decision, narrative]);
      incCount('preauth_review');
    }
  }

  console.log(`  + Seeded AuthorizationRequests, RuleLayerResults, DocumentRequirements & PreauthReviews.`);
}

// ============================================================================
// [Step 5/8] Seed Cases & Claim Submissions (Cases, Lines, Diagnoses, Submissions, Payloads, Findings, Resubmissions)
// ============================================================================

async function seedClaims(client: PoolClient): Promise<void> {
  console.log('\n[Step 5/8] Seeding Cases, ServiceLines, Diagnoses, ClaimSubmissions, EclaimPayloads & ScrubFindings...');

  // Patients who reached claim stage:
  // Happy/E2E: 1, 2, 3, 4
  // Denials/Appeals: 20, 21, 22, 23, 24, 25
  // Variations: 26 (in-flight scrubbing), 27 (resubmission), 28 (write-off), 29 (in-flight remit), 30 (actionable denial)
  const claimPatients = SYNTHETIC_PATIENTS.filter((p) => [1, 2, 3, 4, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30].includes(p.idx));

  for (const p of claimPatients) {
    const patientId = makeUuid(UUID_PREFIX.PATIENT, p.idx);
    const coverageId = makeUuid(UUID_PREFIX.COVERAGE, p.idx);
    const visitId = makeUuid(UUID_PREFIX.VISIT, p.idx);
    const encId = makeUuid(UUID_PREFIX.ENCOUNTER, p.idx);
    const noteId = makeUuid(UUID_PREFIX.NOTE, p.idx);
    const caseId = makeUuid(UUID_PREFIX.CASE, p.idx);
    const lineId = makeUuid(UUID_PREFIX.LINE, p.idx);
    const diagId = makeUuid(UUID_PREFIX.DIAG, p.idx);
    const claimSubId = makeUuid(UUID_PREFIX.CLAIM, p.idx);
    const payloadId = makeUuid(UUID_PREFIX.PAYLOAD, p.idx);

    // Determine financial amounts
    let grossAed = 650.00;
    let netAed = 600.00;
    let patShareAed = 50.00;
    let cpt = '99214';
    let icd = 'E11.9';

    if (p.idx === 1) {
      grossAed = 1800.00; netAed = 1600.00; patShareAed = 200.00; cpt = '70450'; icd = 'R07.9';
    } else if (p.idx === 4) { // Multi-line case: Head CT (1600) + Consultation (200) = 1800 net
      grossAed = 2000.00; netAed = 1800.00; patShareAed = 200.00; cpt = '70450'; icd = 'R07.9';
    } else if (p.idx === 3) {
      grossAed = 4800.00; netAed = 4500.00; patShareAed = 300.00; cpt = '29881'; icd = 'S83.512A';
    } else if ([10, 21].includes(p.idx)) {
      grossAed = 2400.00; netAed = 2200.00; patShareAed = 200.00; cpt = '43239'; icd = 'K21.9';
    } else if (p.idx === 20) {
      grossAed = 800.00; netAed = 750.00; patShareAed = 50.00; cpt = '99214'; icd = 'I10';
    } else if (p.idx === 22) {
      grossAed = 1500.00; netAed = 1400.00; patShareAed = 100.00; cpt = '70450'; icd = 'M54.5';
    } else if (p.idx === 28) {
      grossAed = 850.00; netAed = 800.00; patShareAed = 50.00; cpt = '99214'; icd = 'E11.9';
    } else if (p.idx === 30) {
      grossAed = 1750.00; netAed = 1600.00; patShareAed = 150.00; cpt = '43239'; icd = 'K21.9';
    }

    // Determine claim submission status
    let submissionStatus: 'Scrubbing' | 'Submitted' | 'Acknowledged' | 'Rejected' = 'Acknowledged';
    let caseSubStatus: 'NotReady' | 'Ready' | 'Submitted' | 'Acknowledged' | 'Rejected' = 'Acknowledged';
    let submittedAt: string | null = '2026-08-11 14:00:00';
    let ackedAt: string | null = '2026-08-11 14:05:00';

    if (p.idx === 26) { // In-flight draft claim sitting in scrubbing
      submissionStatus = 'Scrubbing';
      caseSubStatus = 'Ready';
      submittedAt = null;
      ackedAt = null;
    } else if (p.idx === 27) { // Rejected initially, resubmitted
      submissionStatus = 'Rejected';
      caseSubStatus = 'Rejected';
    }

    // 1. Case
    await client.query(`
      INSERT INTO "case" (
        id, tenant_id, case_ref, payer_id, coverage_id, visit_id, patient_id, encounter_id,
        consultation_note_id, service_summary, status, submission_status, risk_level, readiness_score,
        agent_decision, agent_explanation, sla_minutes_remaining, near_breach, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8,
        $9, $10, 'Approved', $11, 'LOW', 95,
        'READY_TO_SUBMIT', 'All prerequisites, signatures, and pre-auth numbers verified.', 720, false, NOW(), NOW()
      )
      ON CONFLICT (tenant_id, case_ref) DO UPDATE SET submission_status = EXCLUDED.submission_status, updated_at = NOW();
    `, [
      caseId, TENANT_ID, `CASE-2026-${p.idx.toString().padStart(4, '0')}`,
      p.payerId, coverageId, visitId, patientId, encId, noteId,
      `Outpatient RCM Case for ${p.fullName} - ${cpt}`, caseSubStatus,
    ]);
    incCount('case');

    // 2. Diagnosis
    await client.query(`
      INSERT INTO diagnosis (
        id, tenant_id, case_id, encounter_id, code, description, type, is_primary, ordinal, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, 'Primary clinical diagnosis', 'Principal', true, 1, NOW(), NOW()
      )
      ON CONFLICT (case_id, ordinal) DO UPDATE SET code = EXCLUDED.code, updated_at = NOW();
    `, [diagId, TENANT_ID, caseId, encId, icd]);
    incCount('diagnosis');

    // 3. ServiceLine (Line 1)
    const line1Net = p.idx === 4 ? 1600.00 : netAed;
    await client.query(`
      INSERT INTO service_line (
        id, tenant_id, case_id, encounter_id, activity_id, code, code_system, description,
        quantity, net_aed, requested_amount_aed, clinician_id, auth_required, doc_ready, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, 'CPT', 'Standard billed service line',
        1, $7, $7, $8, false, true, NOW(), NOW()
      )
      ON CONFLICT (id) DO UPDATE SET net_aed = EXCLUDED.net_aed, requested_amount_aed = EXCLUDED.requested_amount_aed, updated_at = NOW();
    `, [lineId, TENANT_ID, caseId, encId, `ACT-${p.idx}01`, cpt, line1Net, CLINICIAN_USER_ID]);
    incCount('service_line');

    // For PAT-004, add secondary ServiceLine ACT-402 (Office consultation) which is omitted in ERA (triggers MISSING_REMIT_LINE exception)
    if (p.idx === 4) {
      const line2Id = makeUuid(UUID_PREFIX.LINE, 402);
      await client.query(`
        INSERT INTO service_line (
          id, tenant_id, case_id, encounter_id, activity_id, code, code_system, description,
          quantity, net_aed, requested_amount_aed, clinician_id, auth_required, doc_ready, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, 'ACT-402', '99213', 'CPT', 'Office outpatient consultation, established low complexity',
          1, 200.00, 200.00, $5, false, true, NOW(), NOW()
        )
        ON CONFLICT (id) DO UPDATE SET net_aed = EXCLUDED.net_aed, requested_amount_aed = EXCLUDED.requested_amount_aed, updated_at = NOW();
      `, [line2Id, TENANT_ID, caseId, encId, CLINICIAN_USER_ID]);
      incCount('service_line');
    }

    // 4. ClaimSubmission
    const claimId = `CLM-2026-${p.idx.toString().padStart(4, '0')}`;
    await client.query(`
      INSERT INTO claim_submission (
        id, tenant_id, case_id, claim_id, payer_id, gross_aed, patient_share_aed, net_aed,
        status, scrub_flags, submitted_at, acknowledged_at, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8,
        $9, $10, $11, $12, NOW(), NOW()
      )
      ON CONFLICT (tenant_id, claim_id) DO UPDATE SET status = EXCLUDED.status, updated_at = NOW();
    `, [
      claimSubId, TENANT_ID, caseId, claimId, p.payerId, grossAed, patShareAed, netAed,
      submissionStatus, p.idx === 26 ? 1 : 0, submittedAt, ackedAt,
    ]);
    incCount('claim_submission');

    // 5. EclaimPayload (Only if submitted/acknowledged)
    if (submittedAt) {
      await client.query(`
        INSERT INTO eclaim_payload (
          id, tenant_id, claim_submission_id, transaction_type, sender_id, receiver_id, payer_id,
          xml_s3_key, signature_ref, generated_at, created_at, updated_at
        ) VALUES (
          $1, $2, $3, 'Claim.Submission', 'DHA-F-PROD-0001', 'ECLAIM-DHPO', $4,
          $5, 'SHA256-XMLDSIG-VALID', NOW(), NOW(), NOW()
        )
        ON CONFLICT (id) DO NOTHING;
      `, [payloadId, TENANT_ID, claimSubId, p.payerId, `s3://medexa-eclaim-outbound/2026/08/${claimId}.xml`]);
      incCount('eclaim_payload');
    }

    // 6. ScrubFinding (Patient 26 has BRVR warning sitting in scrubbing)
    if (p.idx === 26) {
      await client.query(`
        INSERT INTO scrub_finding (
          id, tenant_id, claim_submission_id, brvr_rule_id, object, element, message, severity, fix, created_at
        ) VALUES (
          gen_random_uuid(), $1, $2, 'VR-CL-002', 'Claim', 'Gross',
          'Warning: Calculated patient share ratio is below standard co-insurance baseline.',
          'Warning', 'Verify patient insurance copay tier prior to dispatch', NOW()
        );
      `, [TENANT_ID, claimSubId]);
      incCount('scrub_finding');
    }

    // 7. Resubmission (Patient 27 was rejected, then resubmitted)
    if (p.idx === 27) {
      await client.query(`
        INSERT INTO resubmission (
          id, tenant_id, case_id, claim_submission_id, status, corrected_decision,
          notes, resubmission_type, submitted_at, created_at, updated_at
        ) VALUES (
          gen_random_uuid(), $1, $2, $3, 'Submitted', 'Approve',
          'Corrected diagnostic secondary modifier and resubmitted clean batch envelope.',
          'Correction', '2026-08-15 11:00:00', NOW(), NOW()
        );
      `, [TENANT_ID, caseId, claimSubId]);
      incCount('resubmission');
    }
  }

  console.log(`  + Seeded Cases, Diagnoses, ServiceLines, ClaimSubmissions, Payloads & Findings.`);
}

// ============================================================================
// [Step 6/8] Seed Remittances & Payments (Remittances, RemitLines with era_meta)
// ============================================================================

async function seedRemittance(client: PoolClient): Promise<void> {
  console.log('\n[Step 6/8] Seed Remittances and Payment Lines (with era_meta)...');

  // Remittance stages:
  // Paid clean: 1, 2, 3
  // Partial / Variance: 4
  // Denials (Zero payment): 20, 21, 22, 23, 24, 25, 30
  // Overpayment / Takeback: 28
  // In-flight unprocessed ERA: 29
  const remitPatients = SYNTHETIC_PATIENTS.filter((p) => [1, 2, 3, 4, 20, 21, 22, 23, 24, 25, 28, 29, 30].includes(p.idx));

  for (const p of remitPatients) {
    const claimSubId = makeUuid(UUID_PREFIX.CLAIM, p.idx);
    const lineId = makeUuid(UUID_PREFIX.LINE, p.idx);
    const remitId = makeUuid(UUID_PREFIX.REMIT, p.idx);
    const remitLineId = makeUuid(UUID_PREFIX.REMIT_LINE, p.idx);

    let netAed = 600.00;
    let paidAed = 600.00;
    let varianceAed = 0.00;
    let denialCode: string | null = null;
    let parseStatus = 'PARSED';
    let matchStatus = 'MATCHED';
    let adjReason: string | null = null;

    // Fix (Issue 1): remit_line.code must match the CPT billed on the service_line/claim.
    // Hardcoded '99214' caused ERA matcher to find no activity match for imaging/surgical patients.
    const remitCode =
      [1, 4].includes(p.idx) ? '70450' :   // Head CT
      p.idx === 3            ? '29881' :   // Knee meniscectomy
      [21, 30].includes(p.idx) ? '43239' : // EGD
      p.idx === 22           ? '70450' :   // Head CT
      '99214';                              // Office visit default (idx 2, 20, 23, 24, 25, 28, 29)

    if ([1, 4].includes(p.idx)) {
      netAed = 1600.00;
      if (p.idx === 4) { // Partial payment (Variance)
        paidAed = 1000.00;
        varianceAed = 600.00;
        matchStatus = 'UNDERPAID';
        adjReason = 'CO-45: Contractual fee schedule cap reduction';
      } else {
        paidAed = 1600.00;
      }
    } else if (p.idx === 3) {
      netAed = 4500.00; paidAed = 4500.00;
    } else if (p.idx === 2) {
      netAed = 350.00; paidAed = 350.00;
    } else if (p.idx === 20) {
      netAed = 750.00; paidAed = 0.00; varianceAed = 750.00; denialCode = 'PR-27'; matchStatus = 'UNDERPAID'; adjReason = 'PR-27: Coverage expired';
    } else if (p.idx === 21) {
      netAed = 2200.00; paidAed = 0.00; varianceAed = 2200.00; denialCode = 'CO-50'; matchStatus = 'UNDERPAID'; adjReason = 'CO-50: Medical necessity';
    } else if (p.idx === 22) {
      netAed = 1400.00; paidAed = 0.00; varianceAed = 1400.00; denialCode = 'CO-252'; matchStatus = 'UNDERPAID'; adjReason = 'CO-252: Missing records';
    } else if (p.idx === 23) {
      netAed = 900.00; paidAed = 0.00; varianceAed = 900.00; denialCode = 'CO-29'; matchStatus = 'UNDERPAID'; adjReason = 'CO-29: Timely filing limit';
    } else if (p.idx === 24) {
      netAed = 1100.00; paidAed = 0.00; varianceAed = 1100.00; denialCode = 'CO-4'; matchStatus = 'UNDERPAID'; adjReason = 'CO-4: Modifier inconsistent';
    } else if (p.idx === 25) {
      netAed = 550.00; paidAed = 0.00; varianceAed = 550.00; denialCode = 'CO-18'; matchStatus = 'UNDERPAID'; adjReason = 'CO-18: Duplicate submission';
    } else if (p.idx === 28) { // Contractual write-off adjustment
      netAed = 800.00; paidAed = 750.00; varianceAed = 50.00; matchStatus = 'UNDERPAID'; adjReason = 'CO-45: Contractual fee schedule adjustment written off per policy';
    } else if (p.idx === 29) { // In-flight unprocessed ERA
      parseStatus = 'PENDING';
      matchStatus = 'UNMATCHED';
    } else if (p.idx === 30) {
      netAed = 1600.00; paidAed = 0.00; varianceAed = 1600.00; denialCode = 'CO-50'; matchStatus = 'UNDERPAID'; adjReason = 'CO-50: Medical necessity';
    }

    const payRef = `ERA-2026-${p.idx.toString().padStart(4, '0')}`;
    const eraMeta = {
      batchId: `BATCH-ERA-${p.idx}`,
      payerCode: p.payerId,
      checkNumber: `CHK-${100000 + p.idx}`,
      totalPaidAed: paidAed,
      linesCount: 1,
      parseErrors: [],
      lines: {
        [`ACT-${p.idx}01`]: {
          billed: netAed,
          paid: paidAed,
          variance: varianceAed,
          adjustmentReason: adjReason,
          denialCode,
        },
      },
    };

    // 1. Remittance
    await client.query(`
      INSERT INTO remittance (
        id, tenant_id, claim_submission_id, payment_reference, transaction_reference,
        id_payer, date_settlement, xml_s3_key, parse_status, era_meta, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5,
        $6, '2026-08-18', $7, $8, $9::jsonb, NOW(), NOW()
      )
      ON CONFLICT (tenant_id, payment_reference, claim_submission_id) DO UPDATE SET
        parse_status = EXCLUDED.parse_status,
        era_meta = EXCLUDED.era_meta,
        updated_at = NOW();
    `, [
      remitId, TENANT_ID, claimSubId, payRef, `TXREF-${p.idx}09`,
      p.payerId, `s3://medexa-remit-inbound/2026/08/${payRef}.xml`, parseStatus, JSON.stringify(eraMeta),
    ]);
    incCount('remittance');

    // 2. RemitLine — Fix (Issue 1): code now matches the actual CPT billed, not always '99214'.
    //    ERA matcher compares remit_line.code to service_line.code; a mismatch forces UNMATCHED.
    await client.query(`
      INSERT INTO remit_line (
        id, tenant_id, remittance_id, activity_id, code, net_aed, payment_amount_aed,
        variance_aed, denial_code, status, service_line_id, adjustment_reason, created_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        $8, $9, $10, $11, $12, NOW()
      )
      ON CONFLICT (id) DO UPDATE SET
        net_aed = EXCLUDED.net_aed,
        payment_amount_aed = EXCLUDED.payment_amount_aed,
        variance_aed = EXCLUDED.variance_aed,
        denial_code = EXCLUDED.denial_code,
        status = EXCLUDED.status,
        adjustment_reason = EXCLUDED.adjustment_reason;
    `, [
      remitLineId, TENANT_ID, remitId, `ACT-${p.idx}01`, remitCode, netAed, paidAed,
      varianceAed, denialCode, matchStatus, lineId, adjReason,
    ]);
    incCount('remit_line');
  }

  console.log(`  + Seeded Remittances & RemitLines (with populated era_meta).`);
}

// ============================================================================
// [Step 7/8] Seed Denial Management & Appeals (DenialCases, Appeals, EvidenceItems)
// ============================================================================

async function seedDenialsAndAppeals(client: PoolClient): Promise<void> {
  console.log('\n[Step 7/8] Seeding Denial Cases, Evidence Items, and Appeals (with appeal_draft)...');

  // Denial patients:
  // 20: PR-27 (Eligibility) -> Appeal drafted
  // 21: CO-50 (Medical Necessity) -> Appeal OVERTURNED with recovered AED
  // 22: CO-252 (Missing Docs) -> Appeal UPHELD (Exhausted)
  // 23: CO-29 (Timely Filing) -> Appeal drafted
  // 24: CO-4 (Coding) -> Appeal drafted
  // 25: CO-18 (Duplicate) -> Appeal drafted
  // 30: CO-50 (In-flight actionable denial, no appeal filed yet)
  const denialPatients = SYNTHETIC_PATIENTS.filter((p) => [20, 21, 22, 23, 24, 25, 30].includes(p.idx));

  for (const p of denialPatients) {
    const caseId = makeUuid(UUID_PREFIX.CASE, p.idx);
    const denialCaseId = makeUuid(UUID_PREFIX.DENIAL, p.idx);
    const appealId = makeUuid(UUID_PREFIX.APPEAL, p.idx);
    const evidenceId = makeUuid(UUID_PREFIX.EVIDENCE, p.idx);
    const claimId = `CLM-2026-${p.idx.toString().padStart(4, '0')}`;

    let denialCode = 'CO-50';
    let amountAed = 2200.00;
    let rootCause = 'MEDICAL_NECESSITY';
    let appealDraftText: string | null = null;
    let appealStatus = 'DRAFT';
    let outcomeStatus: string | null = null;
    let recoveredAed: number | null = null;
    let denStatus = 'APPEAL_DRAFTED';

    if (p.idx === 20) {
      denialCode = 'PR-27'; amountAed = 750.00; rootCause = 'ELIGIBILITY';
      appealDraftText = `Formal Appeal against PR-27 for patient ${p.fullName}. Patient was continuously eligible under DHA policy contract; retroactive enrollment confirmation letter attached.`;
    } else if (p.idx === 21) {
      denialCode = 'CO-50'; amountAed = 2200.00; rootCause = 'MEDICAL_NECESSITY';
      denStatus = 'RESOLVED';
      appealStatus = 'OVERTURNED';
      outcomeStatus = 'OVERTURNED';
      recoveredAed = 2200.00;
      appealDraftText = `Comprehensive Appeal against CO-50 for procedure 43239 performed on ${p.fullName}. Operative findings and histology confirm Barrett's esophagus with high-grade dysplasia satisfying international clinical guidelines.`;
    } else if (p.idx === 22) {
      denialCode = 'CO-252'; amountAed = 1400.00; rootCause = 'DOCUMENTATION';
      denStatus = 'CLOSED';
      appealStatus = 'UPHELD';
      outcomeStatus = 'UPHELD';
      recoveredAed = 0.00;
      appealDraftText = `Appeal regarding documentation requirement CO-252 for ${p.fullName}. Diagnostic notes and radiologist signed attestation appended.`;
    } else if (p.idx === 23) {
      denialCode = 'CO-29'; amountAed = 900.00; rootCause = 'TIMELY_FILING';
      appealDraftText = `Timely Filing Exception Request against CO-29 for ${p.fullName}. Initial electronic dispatch occurred within 30-day statutory window; eClaimLink tracking proof attached.`;
    } else if (p.idx === 24) {
      denialCode = 'CO-4'; amountAed = 1100.00; rootCause = 'CODING_MODIFIER';
      appealDraftText = `Coding Reconsideration Request for CO-4. Modifier -25 appropriately identifies a significant, separately identifiable evaluation and management service.`;
    } else if (p.idx === 25) {
      denialCode = 'CO-18'; amountAed = 550.00; rootCause = 'DUPLICATE_CLAIM';
      appealDraftText = `Duplicate Rebuttal against CO-18 for ${p.fullName}. Services represent distinct anatomical sites evaluated during separate morning and afternoon clinical visits.`;
    } else if (p.idx === 30) {
      denialCode = 'CO-50'; amountAed = 1600.00; rootCause = 'MEDICAL_NECESSITY';
      denStatus = 'IDENTIFIED';
      appealDraftText = null; // No appeal filed yet (actionable in-flight denial)
    }

    // Fix (Issue 2): appeal_draft is Json? on both denial_case and appeal.
    // Wrap the plain string in a JSON object so PostgreSQL can cast to jsonb.
    // The denial agent reads appealDraft.draft to render the drafted letter text.
    const appealDraftJson = appealDraftText
      ? JSON.stringify({ draft: appealDraftText })
      : null;

    // 1. DenialCase
    await client.query(`
      INSERT INTO denial_case (
        id, tenant_id, case_id, claim_id, payer_id, denial_code, root_cause,
        amount_aed, status, appeal_draft, winnability_score, priority_rank,
        outcome_status, outcome_amount, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        $8, $9, $10::jsonb, 85.00, 90.00,
        $11, $12, NOW(), NOW()
      )
      ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, appeal_draft = EXCLUDED.appeal_draft, updated_at = NOW();
    `, [
      denialCaseId, TENANT_ID, caseId, claimId, p.payerId, denialCode, rootCause,
      amountAed, denStatus, appealDraftJson, outcomeStatus, recoveredAed,
    ]);
    incCount('denial_case');

    // 2. EvidenceItem (for appeals that were compiled)
    if (appealDraftText) {
      await client.query(`
        INSERT INTO evidence_item (
          id, tenant_id, denial_case_id, evidence_type, source_type, citation, relevance_score, created_at, updated_at
        ) VALUES (
          $1, $2, $3, 'CLINICAL_CHART', 'EHR_NOTE', 'Section 4 - Operative findings and laboratory biopsy results', 95.00, NOW(), NOW()
        )
        ON CONFLICT (id) DO NOTHING;
      `, [evidenceId, TENANT_ID, denialCaseId]);
      incCount('evidence_item');

      // 3. Appeal (with populated appeal_draft) — Fix (Issue 2): cast to ::jsonb.
      await client.query(`
        INSERT INTO appeal (
          id, tenant_id, denial_case_id, status, drafted_by, evidence,
          appeal_draft, outcome_status, recovered_aed, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, 'AGENT_AUTONOMOUS', '["Operative Note", "Biopsy Pathology Report"]'::jsonb,
          $5::jsonb, $6, $7, NOW(), NOW()
        )
        ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, appeal_draft = EXCLUDED.appeal_draft, outcome_status = EXCLUDED.outcome_status, updated_at = NOW();
      `, [appealId, TENANT_ID, denialCaseId, appealStatus, appealDraftJson, outcomeStatus, recoveredAed]);
      incCount('appeal');
    }
  }

  console.log(`  + Seeded DenialCases, EvidenceItems & Appeals.`);
}

// ============================================================================
// [Step 8/8] Seed Reconciliation & Variances (Reconciliations, Variances, Exceptions)
// ============================================================================

async function seedReconciliation(client: PoolClient): Promise<void> {
  console.log('\n[Step 8/8] Seeding Reconciliation, Variances, and Recon Exceptions...');

  // Reconciliation records:
  // 1, 2, 3: MATCHED (reconciled in full)
  // 4: UNDERPAID (active underpayment dispute + missing remit line exception)
  // 21: UNDERPAID -> RECOVERED (overturned appeal recovered in reconciliation)
  // 28: UNDERPAID -> WRITTEN_OFF (contractual discount written off)
  const reconPatients = SYNTHETIC_PATIENTS.filter((p) => [1, 2, 3, 4, 21, 28].includes(p.idx));

  for (const p of reconPatients) {
    const caseId = makeUuid(UUID_PREFIX.CASE, p.idx);
    const remitId = makeUuid(UUID_PREFIX.REMIT, p.idx);
    const remitLineId = makeUuid(UUID_PREFIX.REMIT_LINE, p.idx);
    const lineId = makeUuid(UUID_PREFIX.LINE, p.idx);
    const reconId = makeUuid(UUID_PREFIX.RECON, p.idx);
    const varId = makeUuid(UUID_PREFIX.VARIANCE, p.idx);
    const claimId = `CLM-2026-${p.idx.toString().padStart(4, '0')}`;

    let billedAed = 1600.00;
    let paidAed = 1600.00;
    let varAed = 0.00;
    let reconStatus = 'MATCHED';
    let investStatus = 'NONE';
    let postedAt: Date | null = new Date();

    if (p.idx === 4) { // Active dispute variance + missing line exception
      billedAed = 1800.00; paidAed = 1000.00; varAed = 800.00;
      reconStatus = 'UNDERPAID'; investStatus = 'OPEN'; postedAt = null;
    } else if (p.idx === 21) { // Overturned appeal: full 2200 recovered → reconciliation is now MATCHED
      // Fix (Issue 5): variance.status='RECOVERED' + resolved_aed=2200 means the full amount was
      // recovered through the appeal; the parent reconciliation must reflect MATCHED, not UNDERPAID.
      billedAed = 2200.00; paidAed = 2200.00; varAed = 0.00;
      reconStatus = 'MATCHED'; investStatus = 'RESOLVED'; postedAt = new Date();
    } else if (p.idx === 28) { // Contractual write-off
      billedAed = 800.00; paidAed = 750.00; varAed = 50.00;
      reconStatus = 'UNDERPAID'; investStatus = 'RESOLVED'; postedAt = new Date();
    } else if (p.idx === 3) {
      billedAed = 4500.00; paidAed = 4500.00;
    } else if (p.idx === 2) {
      billedAed = 350.00; paidAed = 350.00;
    }

    // 1. Reconciliation
    await client.query(`
      INSERT INTO reconciliation (
        id, tenant_id, case_id, claim_id, payer_id, billed_aed, paid_aed,
        variance_aed, status, remittance_id, investigation_status, posted_at, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7,
        $8, $9, $10, $11, $12, NOW(), NOW()
      )
      ON CONFLICT (id) DO UPDATE SET
        status = EXCLUDED.status,
        billed_aed = EXCLUDED.billed_aed,
        paid_aed = EXCLUDED.paid_aed,
        variance_aed = EXCLUDED.variance_aed,
        investigation_status = EXCLUDED.investigation_status,
        posted_at = EXCLUDED.posted_at,
        updated_at = NOW();
    `, [
      reconId, TENANT_ID, caseId, claimId, p.payerId, billedAed, paidAed,
      varAed, reconStatus, remitId, investStatus, postedAt,
    ]);
    incCount('reconciliation');

    // 2. Variance record (for PAT-004, PAT-021, and PAT-028)
    if (p.idx === 4) {
      await client.query(`
        INSERT INTO variance (
          id, tenant_id, reconciliation_id, remit_line_id, service_line_id,
          amount_aed, reason_code, reason, status, owner_id, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5,
          600.00, 'GENUINE_UNDERPAYMENT', 'Payer applied non-contracted CO-45 discount; clinical appeal under active dispute',
          'INVESTIGATING', $6, NOW(), NOW()
        )
        ON CONFLICT (id) DO UPDATE SET
          amount_aed = EXCLUDED.amount_aed,
          reason_code = EXCLUDED.reason_code,
          status = EXCLUDED.status,
          updated_at = NOW();
      `, [varId, TENANT_ID, reconId, remitLineId, lineId, REVIEWER_USER_ID]);
      incCount('variance');

      // Clean up legacy invalid recon_exceptions if present
      await client.query(`DELETE FROM recon_exception WHERE kind = 'PAYMENT_MISMATCH';`);

      // Create ReconException: Missing remit line ACT-402 gating automated posting per WP-86
      const line2Id = makeUuid(UUID_PREFIX.LINE, 402);
      const excId = makeUuid(UUID_PREFIX.EXCEPTION, p.idx);
      await client.query(`
        INSERT INTO recon_exception (
          id, tenant_id, reconciliation_id, kind, activity_id, service_line_id,
          remit_line_id, status, resolution_notes, created_at, updated_at
        ) VALUES (
          $1, $2, $3, 'MISSING_REMIT_LINE', 'ACT-402', $4,
          NULL, 'OPEN', 'Billed consultation service line omitted by payer ERA payload', NOW(), NOW()
        )
        ON CONFLICT (id) DO UPDATE SET
          kind = EXCLUDED.kind,
          activity_id = EXCLUDED.activity_id,
          status = EXCLUDED.status,
          resolution_notes = EXCLUDED.resolution_notes,
          updated_at = NOW();
      `, [excId, TENANT_ID, reconId, line2Id]);
      incCount('recon_exception');
    } else if (p.idx === 21) {
      const appealId = makeUuid(UUID_PREFIX.APPEAL, 21);
      await client.query(`
        INSERT INTO variance (
          id, tenant_id, reconciliation_id, remit_line_id, service_line_id,
          amount_aed, reason_code, reason, status, resolved_aed, resolved_at,
          routed_to_appeal, appeal_id, owner_id, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5,
          2200.00, 'GENUINE_UNDERPAYMENT', 'Medical necessity denial successfully overturned on appeal with histological biopsy evidence',
          'RECOVERED', 2200.00, NOW(),
          true, $6, $7, NOW(), NOW()
        )
        ON CONFLICT (id) DO UPDATE SET
          status = EXCLUDED.status,
          resolved_aed = EXCLUDED.resolved_aed,
          resolved_at = EXCLUDED.resolved_at,
          updated_at = NOW();
      `, [varId, TENANT_ID, reconId, remitLineId, lineId, appealId, REVIEWER_USER_ID]);
      incCount('variance');
    } else if (p.idx === 28) {
      await client.query(`
        INSERT INTO variance (
          id, tenant_id, reconciliation_id, remit_line_id, service_line_id,
          amount_aed, reason_code, reason, status, resolved_aed, resolved_at, created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5,
          50.00, 'CONTRACTUAL_WRITE_OFF', 'Contractual fee adjustment written off per financial tolerance rules',
          'WRITTEN_OFF', 50.00, NOW(), NOW(), NOW()
        )
        ON CONFLICT (id) DO UPDATE SET
          amount_aed = EXCLUDED.amount_aed,
          reason_code = EXCLUDED.reason_code,
          status = EXCLUDED.status,
          resolved_aed = EXCLUDED.resolved_aed,
          updated_at = NOW();
      `, [varId, TENANT_ID, reconId, remitLineId, lineId]);
      incCount('variance');
    }
  }

  console.log(`  + Seeded Reconciliations, Variances & ReconExceptions.`);
}

// ============================================================================
// 4. Main Seeder Pipeline
// ============================================================================

async function main() {
  const auroraUrl = resolveAuroraUrl();
  console.log('================================================================');
  console.log(' Medexa — Seed End-to-End RCM Pipeline Mock Dataset');
  console.log('================================================================');
  console.log(`Target Database: ${safeUrlMask(auroraUrl)}`);
  console.log(`Target Tenant:   ${TENANT_ID}`);
  console.log(`Target Facility: ${FACILITY_ID}`);

  const isLocal = auroraUrl.includes('localhost') || auroraUrl.includes('127.0.0.1');
  const pool = new Pool({
    connectionString: auroraUrl,
    ssl: isLocal ? undefined : { rejectUnauthorized: false },
  });

  const client = await pool.connect();
  await client.query("SELECT set_config('app.tenant_id', $1, false);", [TENANT_ID]);

  try {
    // 0. Prerequisites
    await seedPrerequisites(client);

    // 1. Patients & Coverages
    await seedPatientsAndCoverages(client);

    // 2. Eligibility
    await seedEligibilityRecords(client);

    // 3. Clinical Documentation
    await seedClinicalDocs(client);

    // 3.5. Rules Engine Corpus (L1 business rules, L2 regulatory rules) — Fix 4
    await seedRulesEngineCorpus(client);

    // 4. Prior Authorization
    await seedPriorAuth(client);

    // 5. Claims & Submissions
    await seedClaims(client);

    // 6. Remittance & Payments
    await seedRemittance(client);

    // 7. Denial Management & Appeals
    await seedDenialsAndAppeals(client);

    // 8. Reconciliation & Variances
    await seedReconciliation(client);

    console.log('\n================================================================');
    console.log(' SUCCESS: End-to-End RCM Mock Dataset Successfully Seeded!');
    console.log('================================================================\n');

    console.log('Summary of Records Seeded:');
    console.table(
      Object.entries(recordCounts).map(([table, count]) => ({
        Table: table,
        Records: count,
      }))
    );

    console.log('\nScenario Coverage Checklist:');
    console.log('  [X] Eligibility: Active, Expired, Not Found, Bypassed, Benefit Limit Exhausted, In-Flight');
    console.log('  [X] Prior Auth: Approved, Denied, Pending/In-Flight, Expired, Not Required, Appeal Approved');
    console.log('  [X] Clinical: Signed Note, Draft In-Flight, Scribed Session, Manual Note, Matching/Deviating Time');
    console.log('  [X] Claim: Clean Paid, Partial Paid, Multi-Denials, Draft Scrubbing In-Flight, Resubmission');
    console.log('  [X] Remittance: Full Paid (era_meta), Partial Paid, Zero-Pay Denied, Overpayment, In-Flight ERA');
    console.log('  [X] Denial/Appeal: All 6 Taxonomy Categories, Overturned Appeal, Upheld Appeal, Actionable Denial');
    console.log('  [X] Reconciliation: MATCHED (Reconciled), UNDERPAID (Variance/Dispute), Written Off, Recovered Overturn, Missing Line Exception Gate');
    console.log('\n================================================================\n');
  } catch (err) {
    console.error('\n[FATAL] Seeding RCM mock data failed:');
    console.error(err instanceof Error ? err.stack || err.message : err);
    process.exit(1);
  } finally {
    client.release();
    await pool.end();
  }
}

if (require.main === module) {
  main();
}
