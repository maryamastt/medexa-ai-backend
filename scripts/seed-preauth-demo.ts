/**
 * Seed CLM-PA-A/B/C service orders for WP-173 / Order Authorization Room E2E.
 *
 * Run: npm run seed:preauth-demo
 *
 * Stable order UUIDs match Medexa-FE-AST-Team/lib/mock-data.ts and lib/api/preauth.ts.
 */
import 'dotenv/config';
import { CaseStatus, DiagnosisType, EligibilityOutcome, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { encryptPhi } from '../src/infrastructure/database/phi-crypto';
import { hashValue } from '../src/modules/patients/utils/emirates-id.util';
import {
  DEMO_RUN_CHECKIN_USER_ID,
  DEMO_RUN_FACILITY_ID,
  DEMO_RUN_TENANT_ID,
} from '../src/modules/demo_run/demo-run.constants';

const PREAUTH_DEMO_PAYER_CODE = 'DAMAN';
const PREAUTH_DEMO_PAYER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa01';
const PREAUTH_NEXTCARE_PAYER_CODE = 'NEXTCARE';
const PREAUTH_NEXTCARE_PAYER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa02';

const SCENARIOS = [
  {
    key: 'A',
    caseRef: 'CLM-PA-A',
    payerCode: PREAUTH_DEMO_PAYER_CODE,
    orderId: 'c3a749a1-41dc-456e-a8d9-134f0a958a1b',
    patientId: 'b1111111-1111-4111-8111-111111111111',
    visitId: 'b2222222-2222-4222-8222-222222222222',
    encounterId: 'b3333333-3333-4333-8333-333333333333',
    caseId: 'b4444444-4444-4444-8444-444444444444',
    noteId: 'b5555555-5555-4555-8555-555555555555',
    coverageId: 'b6666666-6666-4666-8666-666666666666',
    patientName: 'Amina Al Mansouri',
    emiratesId: '784-1990-100000A-1',
    mrn: 'MRN-PA-A',
    memberId: 'MEM-PA-A',
    cpt: '70551',
    cptDesc: 'MRI brain without contrast',
    icd: 'G93.9',
    icdDesc: 'Brain disorder, unspecified',
    policyRef: 'DEMO-DAMAN-70551-REQUIRED',
    requirement: 'Required',
    requiredDocs: ['MRI report', 'Clinical indication'],
  },
  {
    key: 'B',
    caseRef: 'CLM-PA-B',
    payerCode: PREAUTH_DEMO_PAYER_CODE,
    orderId: '8a14ffa7-6c9c-4ff8-8fcf-e827206369b5',
    patientId: 'c1111111-1111-4111-8111-111111111111',
    visitId: 'c2222222-2222-4222-8222-222222222222',
    encounterId: 'c3333333-3333-4333-8333-333333333333',
    caseId: 'c4444444-4444-4444-8444-444444444444',
    noteId: 'c5555555-5555-4555-8555-555555555555',
    coverageId: 'c6666666-6666-4666-8666-666666666666',
    patientName: 'Omar Hassan',
    emiratesId: '784-1990-100000B-1',
    mrn: 'MRN-PA-B',
    memberId: 'MEM-PA-B',
    cpt: '99213',
    cptDesc: 'Office/outpatient visit established',
    icd: 'Z00.00',
    icdDesc: 'Encounter for general adult medical examination',
    policyRef: 'DEMO-DAMAN-99213-NOTREQUIRED',
    requirement: 'NotRequired',
    requiredDocs: [],
  },
  {
    key: 'C',
    caseRef: 'CLM-PA-C',
    payerCode: PREAUTH_DEMO_PAYER_CODE,
    orderId: 'eeef8012-8e74-4949-9dff-8f113ec5e9b7',
    patientId: 'd1111111-1111-4111-8111-111111111111',
    visitId: 'd2222222-2222-4222-8222-222222222222',
    encounterId: 'd3333333-3333-4333-8333-333333333333',
    caseId: 'd4444444-4444-4444-8444-444444444444',
    noteId: 'd5555555-5555-4555-8555-555555555555',
    coverageId: 'd6666666-6666-4666-8666-666666666666',
    patientName: 'Layla Rahman',
    emiratesId: '784-1990-100000C-1',
    mrn: 'MRN-PA-C',
    memberId: 'MEM-PA-C',
    cpt: '27447',
    cptDesc: 'Total knee arthroplasty',
    icd: 'M17.11',
    icdDesc: 'Unilateral primary osteoarthritis, right knee',
    policyRef: 'DEMO-DAMAN-27447-UTD',
    requirement: 'UnableToDetermine',
    requiredDocs: [],
  },
  {
    key: 'D',
    caseRef: 'CLM-PA-D',
    orderId: 'f3a749a1-41dc-456e-a8d9-134f0a958a1d',
    patientId: 'e1111111-1111-4111-8111-111111111111',
    visitId: 'e2222222-2222-4222-8222-222222222222',
    encounterId: 'e3333333-3333-4333-8333-333333333333',
    caseId: 'e4444444-4444-4444-8444-444444444444',
    noteId: 'e5555555-5555-4555-8555-555555555555',
    coverageId: 'e6666666-6666-4666-8666-666666666666',
    patientName: 'Fatima Al Ketbi',
    emiratesId: '784-1990-100000D-1',
    mrn: 'MRN-PA-D',
    memberId: 'MEM-PA-D',
    payerCode: PREAUTH_DEMO_PAYER_CODE,
    cpt: '74177',
    cptDesc: 'CT abdomen and pelvis with contrast',
    icd: 'R10.9',
    icdDesc: 'Unspecified abdominal pain',
    policyRef: 'DAMAN-PA-133-OVERRIDE',
    requirement: 'Required',
    requiredDocs: ['Physician report', 'Prior imaging'],
  },
  {
    key: 'E',
    caseRef: 'CLM-PA-E',
    orderId: 'f8a14ffa7-6c9c-4ff8-8fcf-e827206369e5',
    patientId: 'f1111111-1111-4111-8111-111111111111',
    visitId: 'f2222222-2222-4222-8222-222222222222',
    encounterId: 'f3333333-3333-4333-8333-333333333333',
    caseId: 'f4444444-4444-4444-8444-444444444444',
    noteId: 'f5555555-5555-4555-8555-555555555555',
    coverageId: 'f6666666-6666-4666-8666-666666666666',
    patientName: 'Khalid Al Suwaidi',
    emiratesId: '784-1990-100000E-1',
    mrn: 'MRN-PA-E',
    memberId: 'MEM-PA-E',
    payerCode: PREAUTH_NEXTCARE_PAYER_CODE,
    cpt: '97110',
    cptDesc: 'Therapeutic exercises',
    icd: 'M54.5',
    icdDesc: 'Low back pain',
    policyRef: 'NEXTCARE-PA-PT-01',
    requirement: 'Required',
    requiredDocs: [],
  },
  {
    key: 'F',
    caseRef: 'CLM-PA-F',
    orderId: 'feef8012-8e74-4949-9dff-8f113ec5e9b7f',
    patientId: '01111111-1111-4111-8111-111111111111',
    visitId: '02222222-2222-4222-8222-222222222222',
    encounterId: '03333333-3333-4333-8333-333333333333',
    caseId: '04444444-4444-4444-8444-444444444444',
    noteId: '05555555-5555-4555-8555-555555555555',
    coverageId: '06666666-6666-4666-8666-666666666666',
    patientName: 'Noor Al Zaabi',
    emiratesId: '784-1990-100000F-1',
    mrn: 'MRN-PA-F',
    memberId: 'MEM-PA-F',
    payerCode: PREAUTH_DEMO_PAYER_CODE,
    cpt: '72148',
    cptDesc: 'MRI lumbar spine without contrast',
    icd: 'M54.5',
    icdDesc: 'Low back pain',
    policyRef: 'DEMO-DAMAN-72148-CONDITIONAL',
    requirement: 'Conditional',
    requiredDocs: [],
    policyCondition: 'conservative_care_weeks >= 6 OR red_flags_present == true',
  },
] as const;

const databaseUrl =
  process.env.DATABASE_URL ?? 'postgresql://medexa:medexa@localhost:5432/medexa';
const pool = new Pool({ connectionString: databaseUrl });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

async function ensureTenant(): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO tenant (id, name, slug, facility_license, status, region, settings, created_at, updated_at)
    VALUES (
      ${DEMO_RUN_TENANT_ID}::uuid,
      'Demo Run Tenant',
      'demo-run',
      ${DEMO_RUN_FACILITY_ID},
      'ACTIVE',
      'me-central-1',
      '{}'::jsonb,
      NOW(),
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET updated_at = NOW()
  `;
}

async function ensurePayer(): Promise<string> {
  await prisma.$executeRaw`
    INSERT INTO payer (id, payer_code, name, license, type, active, created_at, updated_at)
    VALUES (
      ${PREAUTH_DEMO_PAYER_ID}::uuid,
      ${PREAUTH_DEMO_PAYER_CODE},
      'Daman',
      'INS-DAMAN-DEMO',
      'INSURANCE',
      true,
      NOW(),
      NOW()
    )
    ON CONFLICT (payer_code) DO UPDATE SET
      name = EXCLUDED.name,
      license = EXCLUDED.license,
      type = EXCLUDED.type,
      active = true,
      updated_at = NOW()
  `;

  const rows = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT id::text AS id FROM payer WHERE payer_code = $1 LIMIT 1`,
    PREAUTH_DEMO_PAYER_CODE,
  );
  return rows[0]?.id ?? PREAUTH_DEMO_PAYER_ID;
}

async function ensureNextcarePayer(): Promise<string> {
  await prisma.$executeRaw`
    INSERT INTO payer (id, payer_code, name, license, type, active, created_at, updated_at)
    VALUES (
      ${PREAUTH_NEXTCARE_PAYER_ID}::uuid,
      ${PREAUTH_NEXTCARE_PAYER_CODE},
      'Nextcare',
      'INS-NEXTCARE-DEMO',
      'INSURANCE',
      true,
      NOW(),
      NOW()
    )
    ON CONFLICT (payer_code) DO UPDATE SET
      name = EXCLUDED.name,
      active = true,
      updated_at = NOW()
  `;
  const rows = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT id::text AS id FROM payer WHERE payer_code = $1 LIMIT 1`,
    PREAUTH_NEXTCARE_PAYER_CODE,
  );
  return rows[0]?.id ?? PREAUTH_NEXTCARE_PAYER_ID;
}

async function ensureDictCodes(): Promise<void> {
  for (const row of [
    { code: '70551', desc: 'MRI brain without contrast' },
    { code: '99213', desc: 'Office/outpatient visit established' },
    { code: '27447', desc: 'Total knee arthroplasty' },
    { code: '74177', desc: 'CT abdomen and pelvis with contrast' },
    { code: '97110', desc: 'Therapeutic exercises' },
    { code: '72148', desc: 'MRI lumbar spine without contrast' },
    { code: 'G93.9', desc: 'Brain disorder, unspecified' },
    { code: 'Z00.00', desc: 'Encounter for general adult medical examination' },
    { code: 'M17.11', desc: 'Unilateral primary osteoarthritis, right knee' },
    { code: 'R10.9', desc: 'Unspecified abdominal pain' },
    { code: 'M54.5', desc: 'Low back pain' },
  ]) {
    if (row.code.includes('.')) {
      await prisma.dictIcd10cm.upsert({
        where: { code: row.code },
        create: { code: row.code, description: row.desc, active: true },
        update: { description: row.desc, active: true },
      });
    } else {
      await prisma.dictCpt.upsert({
        where: { code: row.code },
        create: { code: row.code, description: row.desc, active: true },
        update: { description: row.desc, active: true },
      });
    }
  }
}

async function ensurePolicies(): Promise<void> {
  const policyIds: Record<string, string> = {
    A: 'e0000001-0000-4000-8000-000000000001',
    B: 'e0000002-0000-4000-8000-000000000002',
    C: 'e0000003-0000-4000-8000-000000000003',
    D: 'e0000004-0000-4000-8000-000000000004',
    E: 'e0000005-0000-4000-8000-000000000005',
    F: 'e0000006-0000-4000-8000-000000000006',
    '74177-default': 'e0000010-0000-4000-8000-000000000010',
    '97110-default': 'e0000011-0000-4000-8000-000000000011',
  };
  for (const s of SCENARIOS) {
    const payer = s.payerCode;
    const condition =
      'policyCondition' in s && s.policyCondition ? s.policyCondition : null;
    await prisma.$executeRaw`
      INSERT INTO prior_auth_policy (
        id, payer, service_code, service_label, requirement, policy_ref,
        condition, required_docs, status, created_at, updated_at
      )
      VALUES (
        ${policyIds[s.key]}::uuid,
        ${payer},
        ${s.cpt},
        ${s.cptDesc},
        ${s.requirement},
        ${s.policyRef},
        ${condition},
        ${JSON.stringify(s.requiredDocs)}::jsonb,
        'ACTIVE',
        NOW(),
        NOW()
      )
      ON CONFLICT (payer, service_code)
      DO UPDATE SET
        requirement = EXCLUDED.requirement,
        policy_ref = EXCLUDED.policy_ref,
        condition = EXCLUDED.condition,
        required_docs = EXCLUDED.required_docs,
        service_label = EXCLUDED.service_label,
        status = 'ACTIVE',
        updated_at = NOW()
    `;
  }

  await prisma.$executeRaw`
    INSERT INTO prior_auth_policy (
      id, payer, service_code, service_label, requirement, policy_ref,
      required_docs, status, created_at, updated_at
    )
    VALUES (
      ${policyIds['74177-default']}::uuid,
      '',
      '74177',
      'CT abdomen and pelvis with contrast',
      'Required',
      'DHA-IMG-CT-01',
      '[]'::jsonb,
      'ACTIVE',
      NOW(),
      NOW()
    )
    ON CONFLICT (payer, service_code) DO NOTHING
  `;

  await prisma.$executeRaw`
    INSERT INTO prior_auth_policy (
      id, payer, service_code, service_label, requirement, policy_ref,
      condition, required_docs, status, created_at, updated_at
    )
    VALUES (
      ${policyIds['97110-default']}::uuid,
      '',
      '97110',
      'Therapeutic exercises',
      'Conditional',
      'PA-REHAB-PT',
      'sessions_completed >= 6',
      '[]'::jsonb,
      'ACTIVE',
      NOW(),
      NOW()
    )
    ON CONFLICT (payer, service_code) DO NOTHING
  `;
}

async function seedScenario(
  s: (typeof SCENARIOS)[number],
  payerId: string,
): Promise<void> {
  const emiratesHash = hashValue(s.emiratesId);
  const emiratesEnc = encryptPhi(s.emiratesId);
  const nameEnc = encryptPhi(s.patientName);
  const memberHash = hashValue(s.memberId);
  const memberEnc = encryptPhi(s.memberId);

  await prisma.$executeRaw`
    INSERT INTO patient (
      id, tenant_id, mrn, emirates_id, full_name, emirates_id_enc, emirates_id_hash, full_name_enc,
      gender, date_of_birth, nationality, source, created_by, updated_by, created_at, updated_at
    )
    VALUES (
      ${s.patientId}::uuid,
      ${DEMO_RUN_TENANT_ID}::uuid,
      ${s.mrn},
      ${s.emiratesId},
      ${s.patientName},
      ${emiratesEnc},
      ${emiratesHash},
      ${nameEnc},
      'F',
      DATE '1990-01-01',
      'AE',
      'PREAUTH_DEMO',
      'seed',
      'seed',
      NOW(),
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      full_name = EXCLUDED.full_name,
      updated_at = NOW()
  `;

  await prisma.$executeRaw`
    INSERT INTO coverage (
      id, tenant_id, payer_id, patient_id, member_id, member_id_enc, member_id_hash,
      plan_name, network_status, status, effective_from, effective_to,
      created_by, updated_by, created_at, updated_at
    )
    VALUES (
      ${s.coverageId}::uuid,
      ${DEMO_RUN_TENANT_ID}::uuid,
      ${payerId}::uuid,
      ${s.patientId}::uuid,
      ${s.memberId},
      ${memberEnc},
      ${memberHash},
      'Daman Enhanced',
      'IN_NETWORK',
      'ACTIVE',
      DATE '2026-01-01',
      DATE '2026-12-31',
      'seed',
      'seed',
      NOW(),
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET updated_at = NOW()
  `;

  await prisma.$executeRaw`
    INSERT INTO visit (
      id, tenant_id, patient_id, facility_id, department, department_key, visit_type,
      requested_cpt_code, service_description, eligibility_state, coverage_id,
      checked_in_at, checked_in_by, created_by, updated_by, created_at, updated_at
    )
    VALUES (
      ${s.visitId}::uuid,
      ${DEMO_RUN_TENANT_ID}::uuid,
      ${s.patientId}::uuid,
      ${DEMO_RUN_FACILITY_ID},
      'Orthopaedics',
      'orthopaedics',
      'OUTPATIENT',
      ${s.cpt},
      ${s.cptDesc},
      ${EligibilityOutcome.Eligible},
      ${s.coverageId}::uuid,
      NOW(),
      ${DEMO_RUN_CHECKIN_USER_ID}::uuid,
      'seed',
      'seed',
      NOW(),
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      requested_cpt_code = EXCLUDED.requested_cpt_code,
      service_description = EXCLUDED.service_description,
      updated_at = NOW()
  `;

  await prisma.$executeRaw`
    INSERT INTO encounter (
      id, tenant_id, patient_id, visit_id, coverage_id, facility_id, clinician_id,
      encounter_type, start_at, created_by, updated_by, created_at, updated_at
    )
    VALUES (
      ${s.encounterId}::uuid,
      ${DEMO_RUN_TENANT_ID}::uuid,
      ${s.patientId}::uuid,
      ${s.visitId}::uuid,
      ${s.coverageId}::uuid,
      ${DEMO_RUN_FACILITY_ID},
      'DHA-P-DEMO',
      'Outpatient',
      NOW(),
      'seed',
      'seed',
      NOW(),
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET updated_at = NOW()
  `;

  await prisma.$executeRaw`
    INSERT INTO consultation_note (
      id, tenant_id, visit_id, encounter_id, note_kind, status, created_by, updated_by, created_at, updated_at
    )
    VALUES (
      ${s.noteId}::uuid,
      ${DEMO_RUN_TENANT_ID}::uuid,
      ${s.visitId}::uuid,
      ${s.encounterId}::uuid,
      'CONSULTATION',
      'SIGNED',
      'seed',
      'seed',
      NOW(),
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET updated_at = NOW()
  `;

  await prisma.case.upsert({
    where: { id: s.caseId },
    create: {
      id: s.caseId,
      tenantId: DEMO_RUN_TENANT_ID,
      caseRef: s.caseRef,
      payerId,
      coverageId: s.coverageId,
      visitId: s.visitId,
      patientId: s.patientId,
      encounterId: s.encounterId,
      consultationNoteId: s.noteId,
      status: CaseStatus.Pending,
      serviceSummary: s.cptDesc,
      workflowStep: 'Pre-Authorization',
      riskLevel: s.key === 'B' ? 'Low' : 'High',
      readinessScore: s.key === 'B' ? 95 : 40,
      agentDecision: 'Pending',
      agentExplanation: `Preauth demo ${s.key}`,
      slaMinutesRemaining: 120,
      eligibilityReference: `preauth-demo-${s.key}`,
    },
    update: {
      serviceSummary: s.cptDesc,
      workflowStep: 'Pre-Authorization',
      updatedAt: new Date(),
    },
  });

  await prisma.diagnosis.deleteMany({
    where: { tenantId: DEMO_RUN_TENANT_ID, caseId: s.caseId, code: s.icd },
  });
  await prisma.diagnosis.create({
    data: {
      tenantId: DEMO_RUN_TENANT_ID,
      caseId: s.caseId,
      code: s.icd,
      description: s.icdDesc,
      type: DiagnosisType.Principal,
      isPrimary: true,
      ordinal: 1,
    },
  });

  await prisma.$executeRaw`
    INSERT INTO service_order (
      id, tenant_id, visit_id, encounter_id, note_id, code, description,
      ordered_by, ordered_at, auth_requirement, release_state,
      created_by, updated_by, created_at, updated_at
    )
    VALUES (
      ${s.orderId}::uuid,
      ${DEMO_RUN_TENANT_ID}::uuid,
      ${s.visitId}::uuid,
      ${s.encounterId}::uuid,
      ${s.noteId}::uuid,
      ${s.cpt},
      ${s.cptDesc},
      ${DEMO_RUN_CHECKIN_USER_ID}::uuid,
      NOW(),
      'UnableToDetermine',
      'Blocked',
      'seed',
      'seed',
      NOW(),
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      code = EXCLUDED.code,
      description = EXCLUDED.description,
      updated_at = NOW()
  `;

  console.log(`  ${s.caseRef} → order ${s.orderId} (${s.cpt})`);
}

async function main(): Promise<void> {
  console.log('Seeding preauth demo (CLM-PA-A through F)...');
  await ensureTenant();
  const damanPayerId = await ensurePayer();
  const nextcarePayerId = await ensureNextcarePayer();
  await ensureDictCodes();
  await ensurePolicies();

  const payerByCode: Record<string, string> = {
    [PREAUTH_DEMO_PAYER_CODE]: damanPayerId,
    [PREAUTH_NEXTCARE_PAYER_CODE]: nextcarePayerId,
  };

  const existingCheckIn = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT id::text AS id FROM app_user WHERE id = $1::uuid LIMIT 1`,
    DEMO_RUN_CHECKIN_USER_ID,
  );
  if (!existingCheckIn[0]?.id) {
    console.warn(
      'WARN: app_user for check-in not found — run npm run seed:demo-run first for DEMO_RUN_CHECKIN_USER_ID',
    );
  }

  for (const s of SCENARIOS) {
    const payerId = payerByCode[s.payerCode] ?? damanPayerId;
    await seedScenario(s, payerId);
  }

  console.log('done');
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
