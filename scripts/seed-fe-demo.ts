/**
 * FE demo seed — tenant, auth user, patient, coverage, draft claims (CLM-1009/1020/1024).
 * Idempotent: safe to run multiple times.
 *
 * Run: npm run seed:fe-demo
 *
 * Note: Supabase `patient` / `coverage` lack plaintext emirates_id / member_id columns
 * that exist in prisma/schema.prisma. Clinical rows are upserted via Prisma $executeRaw
 * against the live columns (encrypted + hash). Auth tables use TypeORM (users/tenants).
 */
import 'dotenv/config';
import {
  PrismaClient,
} from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { DataSource } from 'typeorm';
import {
  encryptField,
  hashValue,
} from '../src/modules/patients/utils/emirates-id.util';
import { Tenant as AuthTenant } from '../src/modules/accounts/entities/tenant.entity';
import { User as AuthUser } from '../src/modules/accounts/entities/user.entity';
import { Role } from '../src/modules/accounts/entities/role.entity';
import { Permission } from '../src/modules/accounts/entities/permission.entity';
import { RolePermission } from '../src/modules/accounts/entities/role-permission.entity';
import type { RcmEligibilityMockPrisma } from '../src/modules/eligibility/qa/rcm-eligibility-production-mock.seed';

const TENANT_ID = 'ac946e7c-2d90-4443-941a-4c7f45258bc4';
const TENANT_SLUG = 'fe-demo';
const TENANT_NAME = 'FE Demo Tenant';
const USER_SUB = 'test-dev-user';
const PATIENT_ID = 'a11a1111-1111-4111-8111-111111111111';
const COVERAGE_ID = 'b22b2222-2222-4222-8222-222222222222';
const APP_USER_ID = 'c33c3333-3333-4333-8333-333333333333';
const PAYER_ID = 'c44c4444-4444-4444-8444-444444444444';
const EMIRATES_ID = '784-1995-6667778-0';
const PATIENT_NAME = 'Yousef Al Shamsi';
const PAYER_CODE = 'NEXTCARE';
const MEMBER_ID = 'MLG-71330';

const CLAIMS = [
  {
    caseId: '15463a8d-493f-48df-9879-65c79b86e335',
    claimId: 'CLM-1009',
    encounterId: 'd44d4444-4444-4444-8444-444444444009',
    visitId: 'e55e5555-5555-4555-8555-555555555009',
    noteId: 'f66f6666-6666-4666-8666-666666666009',
    submissionId: '17717717-1717-4171-8171-171717171009',
    clinicianId: 'DHA-P-1234567',
    netAed: 150,
  },
  {
    caseId: '39ce8ed3-618a-489d-9b8f-5737fa4e0d56',
    claimId: 'CLM-1020',
    encounterId: 'd44d4444-4444-4444-8444-444444444020',
    visitId: 'e55e5555-5555-4555-8555-555555555020',
    noteId: 'f66f6666-6666-4666-8666-666666666020',
    submissionId: '17717717-1717-4171-8171-171717171020',
    clinicianId: 'DHA-P-1234567',
    netAed: 150,
  },
  {
    caseId: '20fd1674-3d9b-48f9-9ab5-f9e85dc9d080',
    claimId: 'CLM-1024',
    encounterId: 'd44d4444-4444-4444-8444-444444444024',
    visitId: 'e55e5555-5555-4555-8555-555555555024',
    noteId: 'f66f6666-6666-4666-8666-666666666024',
    submissionId: '17717717-1717-4171-8171-171717171024',
    clinicianId: 'DHA-P-1234567',
    netAed: 150,
  },
] as const;

/** Stable per-claim EligibilityCheck UUID so visit + case share one reference. */
function eligibilityRefFor(claimId: string): string {
  const map: Record<string, string> = {
    'CLM-1009': 'f11f1111-1111-4111-8111-111111111009',
    'CLM-1020': 'f11f1111-1111-4111-8111-111111111020',
    'CLM-1024': 'f11f1111-1111-4111-8111-111111111024',
  };
  return map[claimId] ?? 'f11f1111-1111-4111-8111-111111111000';
}

const databaseUrl =
  process.env.DATABASE_URL ?? 'postgresql://medexa:medexa@localhost:5432/medexa';
const pool = new Pool({ connectionString: databaseUrl });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

function phiBytes(value: string): Buffer {
  return encryptField(value);
}

function authDataSource(): DataSource {
  return new DataSource({
    type: 'postgres',
    url: process.env.DATABASE_URL,
    entities: [AuthTenant, AuthUser, Role, Permission, RolePermission],
    synchronize: true,
    logging: false,
  });
}

async function ensureDictCodes(): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO dict_cpt (code, description, active)
    VALUES ('99213', 'Office visit, established patient', true)
    ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description, active = true
  `;
  await prisma.$executeRaw`
    INSERT INTO dict_icd10cm (code, description, active)
    VALUES ('J02.9', 'Acute pharyngitis, unspecified', true)
    ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description, active = true
  `;
}

async function ensurePrismaTenant(): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO tenant (id, name, slug, facility_license, status, region, settings, created_at, updated_at)
    VALUES (
      ${TENANT_ID}::uuid,
      ${TENANT_NAME},
      ${TENANT_SLUG},
      'DHA-F-0001009',
      'ACTIVE',
      'me-central-1',
      '{}'::jsonb,
      NOW(),
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      slug = EXCLUDED.slug,
      status = EXCLUDED.status,
      updated_at = NOW()
  `;
  console.log(`tenant ${TENANT_ID}`);
}

async function ensureAuthUser(): Promise<void> {
  const ds = authDataSource();
  await ds.initialize();
  try {
    const tenantRepo = ds.getRepository(AuthTenant);
    let tenant = await tenantRepo.findOne({ where: { id: TENANT_ID } });
    if (!tenant) {
      tenant = tenantRepo.create({
        id: TENANT_ID,
        name: TENANT_NAME,
        slug: TENANT_SLUG,
        status: 'ACTIVE',
      });
    } else {
      Object.assign(tenant, { name: TENANT_NAME, slug: TENANT_SLUG, status: 'ACTIVE' });
    }
    await tenantRepo.save(tenant);

    const roleRepo = ds.getRepository(Role);
    let role = await roleRepo.findOne({ where: { name: 'FE_DEMO_USER' } });
    if (!role) {
      role = await roleRepo.save(roleRepo.create({ name: 'FE_DEMO_USER', isActive: true }));
    } else if (!role.isActive) {
      role.isActive = true;
      await roleRepo.save(role);
    }

    const userRepo = ds.getRepository(AuthUser);
    let user = await userRepo.findOne({ where: { cognitoSub: USER_SUB } });
    if (!user) {
      user = userRepo.create({
        cognitoSub: USER_SUB,
        email: 'fe-demo@medexa.local',
        firstName: 'FE',
        lastName: 'Demo',
        tenant,
        role,
        isActive: true,
      });
    } else {
      Object.assign(user, {
        email: 'fe-demo@medexa.local',
        firstName: 'FE',
        lastName: 'Demo',
        tenant,
        role,
        isActive: true,
      });
    }
    await userRepo.save(user);
    console.log(`auth user ${USER_SUB}`);
  } finally {
    await ds.destroy();
  }
}

async function ensureAppUser(): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO app_user (
      id, tenant_id, cognito_sub, email, display_name, status,
      mfa_enabled, created_by, updated_by, created_at, updated_at
    )
    VALUES (
      ${APP_USER_ID}::uuid,
      ${TENANT_ID}::uuid,
      ${USER_SUB},
      'fe-demo@medexa.local',
      'FE Demo User',
      'ACTIVE',
      false,
      'seed',
      'seed',
      NOW(),
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      tenant_id = EXCLUDED.tenant_id,
      cognito_sub = EXCLUDED.cognito_sub,
      email = EXCLUDED.email,
      display_name = EXCLUDED.display_name,
      status = EXCLUDED.status,
      updated_at = NOW()
  `;
}

async function ensurePayer(): Promise<string> {
  const found = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT id::text AS id FROM payer WHERE payer_code = $1 LIMIT 1`,
    PAYER_CODE,
  );
  if (found[0]?.id) {
    const payerId = found[0].id;
    await prisma.$executeRawUnsafe(
      `UPDATE payer SET name = $2, license = $3, type = 'INSURANCE', active = true, updated_at = NOW()
       WHERE id = $1::uuid`,
      payerId,
      'NextCare',
      'INS-NC-001',
    );
    return payerId;
  }

  const inserted = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `INSERT INTO payer (id, payer_code, name, license, type, active, created_at, updated_at)
     VALUES ($1::uuid, $2, $3, $4, 'INSURANCE', true, NOW(), NOW())
     ON CONFLICT (id) DO UPDATE SET
       payer_code = EXCLUDED.payer_code,
       name = EXCLUDED.name,
       license = EXCLUDED.license,
       type = EXCLUDED.type,
       active = true,
       updated_at = NOW()
     RETURNING id::text AS id`,
    PAYER_ID,
    PAYER_CODE,
    'NextCare',
    'INS-NC-001',
  );
  return inserted[0].id;
}

async function ensurePatient(): Promise<void> {
  const emiratesIdHash = hashValue(EMIRATES_ID);
  const emiratesEnc = phiBytes(EMIRATES_ID);
  const nameEnc = phiBytes(PATIENT_NAME);

  const found = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT id::text AS id FROM patient
     WHERE id = $1::uuid OR (tenant_id = $2::uuid AND emirates_id_hash = $3)
     LIMIT 1`,
    PATIENT_ID,
    TENANT_ID,
    emiratesIdHash,
  );
  if (found[0]?.id) {
    await prisma.$executeRawUnsafe(
      `UPDATE patient SET
         mrn = $2,
         emirates_id_enc = $3,
         emirates_id_hash = $4,
         full_name_enc = $5,
         gender = 'Male',
         nationality = 'AE',
         source = 'SCRIBE',
         updated_at = NOW()
       WHERE id = $1::uuid`,
      found[0].id,
      'MRN-FE-YOUSEF',
      emiratesEnc,
      emiratesIdHash,
      nameEnc,
    );
  } else {
    await prisma.$executeRaw`
      INSERT INTO patient (
        id, tenant_id, mrn, emirates_id_enc, emirates_id_hash, full_name_enc,
        gender, nationality, source, created_by, updated_by, created_at, updated_at
      )
      VALUES (
        ${PATIENT_ID}::uuid,
        ${TENANT_ID}::uuid,
        'MRN-FE-YOUSEF',
        ${emiratesEnc},
        ${emiratesIdHash},
        ${nameEnc},
        'Male',
        'AE',
        'SCRIBE',
        'seed',
        'seed',
        NOW(),
        NOW()
      )
      ON CONFLICT (id) DO UPDATE SET
        mrn = EXCLUDED.mrn,
        emirates_id_enc = EXCLUDED.emirates_id_enc,
        emirates_id_hash = EXCLUDED.emirates_id_hash,
        full_name_enc = EXCLUDED.full_name_enc,
        gender = EXCLUDED.gender,
        nationality = EXCLUDED.nationality,
        updated_at = NOW()
    `;
  }
  console.log(`patient ${PATIENT_NAME} (${EMIRATES_ID})`);
}

async function ensureCoverage(payerId: string): Promise<void> {
  const memberIdHash = hashValue(MEMBER_ID);
  const memberEnc = phiBytes(MEMBER_ID);

  const found = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT id::text AS id FROM coverage
     WHERE id = $1::uuid OR (tenant_id = $2::uuid AND payer_id = $3::uuid AND member_id_hash = $4)
     LIMIT 1`,
    COVERAGE_ID,
    TENANT_ID,
    payerId,
    memberIdHash,
  );
  if (found[0]?.id) {
    await prisma.$executeRawUnsafe(
      `UPDATE coverage SET
         patient_id = $2::uuid,
         member_id_enc = $3,
         member_id_hash = $4,
         plan_name = 'Gold',
         network_status = 'IN_NETWORK',
         status = 'ACTIVE',
         effective_from = DATE '2026-01-01',
         effective_to = DATE '2026-12-31',
         updated_at = NOW()
       WHERE id = $1::uuid`,
      found[0].id,
      PATIENT_ID,
      memberEnc,
      memberIdHash,
    );
  } else {
    await prisma.$executeRaw`
      INSERT INTO coverage (
        id, tenant_id, payer_id, patient_id, member_id_enc, member_id_hash,
        plan_name, network_status, status, effective_from, effective_to,
        created_by, updated_by, created_at, updated_at
      )
      VALUES (
        ${COVERAGE_ID}::uuid,
        ${TENANT_ID}::uuid,
        ${payerId}::uuid,
        ${PATIENT_ID}::uuid,
        ${memberEnc},
        ${memberIdHash},
        'Gold',
        'IN_NETWORK',
        'ACTIVE',
        DATE '2026-01-01',
        DATE '2026-12-31',
        'seed',
        'seed',
        NOW(),
        NOW()
      )
      ON CONFLICT (id) DO UPDATE SET
        patient_id = EXCLUDED.patient_id,
        member_id_enc = EXCLUDED.member_id_enc,
        member_id_hash = EXCLUDED.member_id_hash,
        plan_name = EXCLUDED.plan_name,
        network_status = EXCLUDED.network_status,
        status = EXCLUDED.status,
        updated_at = NOW()
    `;
  }
  console.log(`coverage ${PAYER_CODE} member=${MEMBER_ID}`);
}

async function ensureClaim(
  demo: (typeof CLAIMS)[number],
  payerId: string,
): Promise<void> {
  const now = new Date();

  await prisma.$executeRaw`
    INSERT INTO encounter (
      id, tenant_id, patient_id, facility_id, clinician_id, encounter_type,
      start_at, created_by, updated_by, created_at, updated_at
    )
    VALUES (
      ${demo.encounterId}::uuid,
      ${TENANT_ID}::uuid,
      ${PATIENT_ID}::uuid,
      'DHA-F-0001009',
      ${demo.clinicianId},
      'Outpatient',
      ${now},
      'seed',
      'seed',
      NOW(),
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      patient_id = EXCLUDED.patient_id,
      clinician_id = EXCLUDED.clinician_id,
      updated_at = NOW()
  `;

  await prisma.$executeRaw`
    INSERT INTO visit (
      id, tenant_id, patient_id, coverage_id, facility_id, department, department_key,
      visit_type, registered_on, requested_cpt_code, service_description, benefit_category,
      service_context_source, checked_in_at, checked_in_by, eligibility_state, eligibility_reference,
      created_by, updated_by, created_at, updated_at
    )
    VALUES (
      ${demo.visitId}::uuid,
      ${TENANT_ID}::uuid,
      ${PATIENT_ID}::uuid,
      ${COVERAGE_ID}::uuid,
      'DHA-F-0001009',
      'General Medicine',
      'general-medicine',
      'SCHEDULED',
      CURRENT_DATE,
      '99213',
      'Office visit — FE demo',
      'Evaluation and Management',
      'MANUAL',
      ${now},
      ${APP_USER_ID}::uuid,
      'Eligible',
      ${eligibilityRefFor(demo.claimId)},
      'seed',
      'seed',
      NOW(),
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      patient_id = EXCLUDED.patient_id,
      coverage_id = EXCLUDED.coverage_id,
      eligibility_state = EXCLUDED.eligibility_state,
      eligibility_reference = EXCLUDED.eligibility_reference,
      updated_at = NOW()
  `;

  await prisma.$executeRaw`
    INSERT INTO consultation_note (
      id, tenant_id, visit_id, encounter_id, note_kind, status,
      created_by, updated_by, created_at, updated_at
    )
    VALUES (
      ${demo.noteId}::uuid,
      ${TENANT_ID}::uuid,
      ${demo.visitId}::uuid,
      ${demo.encounterId}::uuid,
      'CONSULTATION',
      'DRAFT',
      'seed',
      'seed',
      NOW(),
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET updated_at = NOW()
  `;

  await prisma.$executeRaw`
    INSERT INTO "case" (
      id, tenant_id, case_ref, payer_id, coverage_id, visit_id, patient_id, encounter_id,
      status, submission_status, consultation_note_id, service_summary, workflow_step,
      risk_level, readiness_score, agent_decision, agent_explanation, sla_minutes_remaining,
      near_breach, shadow_mode, review_status, decision_status, billing_status, payment_status,
      eligibility_reference, created_by, updated_by, created_at, updated_at
    )
    VALUES (
      ${demo.caseId}::uuid,
      ${TENANT_ID}::uuid,
      ${demo.claimId},
      ${payerId}::uuid,
      ${COVERAGE_ID}::uuid,
      ${demo.visitId}::uuid,
      ${PATIENT_ID}::uuid,
      ${demo.encounterId}::uuid,
      'Approved',
      'Ready',
      ${demo.noteId}::uuid,
      'Office visit — FE demo',
      'ELIGIBILITY',
      'LOW',
      85,
      'APPROVE',
      'FE demo seed case',
      120,
      false,
      false,
      'PENDING',
      'PENDING',
      'READY',
      'NOT_DUE',
      ${eligibilityRefFor(demo.claimId)},
      'seed',
      'seed',
      NOW(),
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      case_ref = EXCLUDED.case_ref,
      patient_id = EXCLUDED.patient_id,
      coverage_id = EXCLUDED.coverage_id,
      status = 'Approved',
      submission_status = 'Ready',
      billing_status = 'READY',
      eligibility_reference = EXCLUDED.eligibility_reference,
      updated_at = NOW()
  `;

  const diagnosisRows = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT id::text AS id FROM diagnosis WHERE case_id = $1::uuid AND ordinal = 1 LIMIT 1`,
    demo.caseId,
  );
  if (diagnosisRows[0]?.id) {
    await prisma.$executeRawUnsafe(
      `UPDATE diagnosis SET
         encounter_id = $2::uuid,
         code = 'J02.9',
         description = 'Acute pharyngitis, unspecified',
         type = 'Principal',
         is_primary = true,
         updated_at = NOW()
       WHERE id = $1::uuid`,
      diagnosisRows[0].id,
      demo.encounterId,
    );
  } else {
    await prisma.$executeRaw`
      INSERT INTO diagnosis (
        id, tenant_id, case_id, encounter_id, code, description, type, is_primary, ordinal,
        created_by, updated_by, created_at, updated_at
      )
      VALUES (
        gen_random_uuid(),
        ${TENANT_ID}::uuid,
        ${demo.caseId}::uuid,
        ${demo.encounterId}::uuid,
        'J02.9',
        'Acute pharyngitis, unspecified',
        'Principal',
        true,
        1,
        'seed',
        'seed',
        NOW(),
        NOW()
      )
    `;
  }

  const activityId = `ACT-${demo.claimId}`;
  const serviceLineRows = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT id::text AS id FROM service_line WHERE case_id = $1::uuid AND activity_id = $2 LIMIT 1`,
    demo.caseId,
    activityId,
  );
  if (serviceLineRows[0]?.id) {
    await prisma.$executeRawUnsafe(
      `UPDATE service_line SET
         code = '99213',
         code_system = 'CPT',
         description = 'Office visit',
         quantity = 1,
         net_aed = $2,
         clinician_id = $3,
         auth_required = false,
         doc_ready = true,
         diagnosis_refs = '[]'::jsonb,
         auth_decision = 'PENDING',
         requested_amount_aed = $2,
         updated_at = NOW()
       WHERE id = $1::uuid`,
      serviceLineRows[0].id,
      demo.netAed,
      demo.clinicianId,
    );
  } else {
    await prisma.$executeRaw`
      INSERT INTO service_line (
        id, tenant_id, case_id, activity_id, code, code_system, description, quantity,
        net_aed, clinician_id, auth_required, doc_ready, diagnosis_refs, auth_decision,
        requested_amount_aed, created_by, updated_by, created_at, updated_at
      )
      VALUES (
        gen_random_uuid(),
        ${TENANT_ID}::uuid,
        ${demo.caseId}::uuid,
        ${activityId},
        '99213',
        'CPT',
        'Office visit',
        1,
        ${demo.netAed},
        ${demo.clinicianId},
        false,
        true,
        '[]'::jsonb,
        'PENDING',
        ${demo.netAed},
        'seed',
        'seed',
        NOW(),
        NOW()
      )
    `;
  }

  // ClaimSubmission.status Scrubbing + scrub_flags=0 -> API DRAFT
  const submissionRows = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT id::text AS id FROM claim_submission
     WHERE id = $1::uuid OR (tenant_id = $2::uuid AND claim_id = $3)
     LIMIT 1`,
    demo.submissionId,
    TENANT_ID,
    demo.claimId,
  );
  if (submissionRows[0]?.id) {
    await prisma.$executeRawUnsafe(
      `UPDATE claim_submission SET
         case_id = $2::uuid,
         payer_id = $3::uuid,
         gross_aed = $4,
         patient_share_aed = 0,
         net_aed = $4,
         status = 'Scrubbing',
         scrub_flags = 0,
         disposition_flag = 'PRODUCTION',
         updated_at = NOW()
       WHERE id = $1::uuid`,
      submissionRows[0].id,
      demo.caseId,
      payerId,
      demo.netAed,
    );
  } else {
    await prisma.$executeRaw`
      INSERT INTO claim_submission (
        id, tenant_id, case_id, claim_id, payer_id, gross_aed, patient_share_aed, net_aed,
        status, scrub_flags, disposition_flag, created_by, updated_by, created_at, updated_at
      )
      VALUES (
        ${demo.submissionId}::uuid,
        ${TENANT_ID}::uuid,
        ${demo.caseId}::uuid,
        ${demo.claimId},
        ${payerId}::uuid,
        ${demo.netAed},
        0,
        ${demo.netAed},
        'Scrubbing',
        0,
        'PRODUCTION',
        'seed',
        'seed',
        NOW(),
        NOW()
      )
    `;
  }

  console.log(
    `seeded ${demo.claimId} (case status=Approved, submission_status=Ready, billing_status=READY, claim_submission=DRAFT/Scrubbing)`,
  );
}

async function verify(): Promise<void> {
  const patients = await prisma.$queryRawUnsafe<{ id: string; mrn: string }[]>(
    `SELECT id::text AS id, mrn FROM patient
     WHERE tenant_id = $1::uuid AND emirates_id_hash = $2`,
    TENANT_ID,
    hashValue(EMIRATES_ID),
  );
  const cases = await prisma.$queryRawUnsafe<
    {
      case_ref: string;
      status: string;
      submission_status: string;
      billing_status: string;
      patient_id: string;
    }[]
  >(
    `SELECT case_ref, status::text AS status, submission_status::text AS submission_status,
            billing_status, patient_id::text AS patient_id
     FROM "case"
     WHERE tenant_id = $1::uuid AND case_ref = ANY($2::text[])
     ORDER BY case_ref`,
    TENANT_ID,
    CLAIMS.map((c) => c.claimId),
  );
  const submissions = await prisma.$queryRawUnsafe<
    { claim_id: string; status: string; scrub_flags: number; gross_aed: string }[]
  >(
    `SELECT claim_id, status::text AS status, scrub_flags, gross_aed::text AS gross_aed
     FROM claim_submission
     WHERE tenant_id = $1::uuid AND claim_id = ANY($2::text[])
     ORDER BY claim_id`,
    TENANT_ID,
    CLAIMS.map((c) => c.claimId),
  );

  console.log('verify patient:', patients[0] ? `${PATIENT_NAME} (${patients[0].mrn})` : 'missing');
  console.log('verify cases:', cases);
  console.log('verify claim_submissions:', submissions);
  console.log(
    'apiStatus map: case.submission_status=Ready, case.billing_status=READY, ' +
      'claim_submission.status=Scrubbing + scrub_flags=0 → API SubmissionStatus=DRAFT',
  );
}

async function main(): Promise<void> {
  await prisma.$connect();
  await ensureDictCodes();
  await ensurePrismaTenant();
  await ensureAuthUser();
  await ensureAppUser();
  const payerId = await ensurePayer();
  await ensurePatient();
  await ensureCoverage(payerId);
  for (const demo of CLAIMS) {
    await ensureClaim(demo, payerId);
  }
  await verify();
  console.log('Seed complete, all test data seeded');

  if (process.env.RCM_PRODUCTION_MOCK_SEED === 'true') {
    const { seedRcmEligibilityProductionMock } = await import(
      '../src/modules/eligibility/qa/rcm-eligibility-production-mock.seed'
    );
    const rcm = await seedRcmEligibilityProductionMock(
      prisma as unknown as RcmEligibilityMockPrisma,
    );
    console.log(
      'RCM Eligibility production-mock subset loaded:',
      rcm.scenarios.map((s) => `${s.rcmReference}=${s.outcome}`).join(', '),
    );
  } else {
    console.log(
      'RCM Eligibility production-mock skipped (set RCM_PRODUCTION_MOCK_SEED=true to load 001/002/025/026)',
    );
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
