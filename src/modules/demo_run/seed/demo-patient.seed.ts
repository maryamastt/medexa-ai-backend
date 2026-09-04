/**
 * Seed four demo-run patients + coverage for tenant 00000000-0000-4000-8000-000000000001.
 * Run: npm run seed:demo-run
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import {
  hashValue,
} from '../../patients/utils/emirates-id.util';
import { encryptPhi } from '../../../infrastructure/database/phi-crypto';
import {
  DEMO_RUN_APP_USER_ID,
  DEMO_RUN_CHECKIN_USER_ID,
  DEMO_RUN_CHECKIN_USER_SUB,
  DEMO_RUN_ELIGIBILITY_ROLE_ID,
  DEMO_RUN_FACILITY_ID,
  DEMO_RUN_PAYER_CODE,
  DEMO_RUN_TENANT_ID,
} from '../demo-run.constants';
import { DEMO_PATIENT_PROFILES } from '../profiles/demo-patient-profiles';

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
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name,
      slug = EXCLUDED.slug,
      facility_license = EXCLUDED.facility_license,
      updated_at = NOW()
  `;
}

const DEMO_RUN_LAB_SCOPES = JSON.stringify([
  'eligibility:read',
  'eligibility:run',
  'eligibility:bypass',
  'preauth:read',
  'preauth:write',
  'preauth:submit',
  'agent:run',
  'claim:write',
  'claim:submit',
  'reconciliation:write',
  'denial:write',
  'clinical:write',
  'document:write',
]);

function stableUuid(seed: string): string {
  const hex = seed.replace(/[^a-f0-9]/gi, '').padEnd(32, '0').slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

async function ensureEligibilityRole(): Promise<string> {
  const existing = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT id::text AS id FROM role WHERE key = 'DEMO_RUN_ELIGIBILITY' LIMIT 1`,
  );
  if (existing[0]?.id) {
    await prisma.$executeRaw`
      UPDATE role SET scopes = ${DEMO_RUN_LAB_SCOPES}::jsonb, name = 'Demo Run Eligibility'
      WHERE id = ${existing[0].id}::uuid
    `;
    return existing[0].id;
  }

  await prisma.$executeRaw`
    INSERT INTO role (id, key, name, description, scopes, is_system)
    VALUES (
      ${DEMO_RUN_ELIGIBILITY_ROLE_ID}::uuid,
      'DEMO_RUN_ELIGIBILITY',
      'Demo Run Eligibility',
      'Demo Run Eligibility + Live Pipeline Lab',
      ${DEMO_RUN_LAB_SCOPES}::jsonb,
      true
    )
  `;
  return DEMO_RUN_ELIGIBILITY_ROLE_ID;
}

async function ensureCheckInReviewer(roleId: string): Promise<void> {
  const existing = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT id::text AS id FROM app_user WHERE cognito_sub = $1 LIMIT 1`,
    DEMO_RUN_CHECKIN_USER_SUB,
  );

  let reviewerId = existing[0]?.id;
  if (reviewerId) {
    await prisma.$executeRaw`
      UPDATE app_user SET
        tenant_id = ${DEMO_RUN_TENANT_ID}::uuid,
        email = 'eligibility.qa@medexa.local',
        display_name = 'Eligibility Reviewer',
        status = 'ACTIVE',
        updated_at = NOW()
      WHERE id = ${reviewerId}::uuid
    `;
  } else {
    reviewerId = DEMO_RUN_CHECKIN_USER_ID;
    await prisma.$executeRaw`
      INSERT INTO app_user (
        id, tenant_id, cognito_sub, email, display_name, status,
        mfa_enabled, created_by, updated_by, created_at, updated_at
      )
      VALUES (
        ${reviewerId}::uuid,
        ${DEMO_RUN_TENANT_ID}::uuid,
        ${DEMO_RUN_CHECKIN_USER_SUB},
        'eligibility.qa@medexa.local',
        'Eligibility Reviewer',
        'ACTIVE',
        false,
        'seed:demo-run',
        'seed:demo-run',
        NOW(),
        NOW()
      )
    `;
  }

  const mapping = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT id::text AS id FROM user_role
     WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND role_id = $3::uuid LIMIT 1`,
    DEMO_RUN_TENANT_ID,
    reviewerId,
    roleId,
  );
  if (!mapping[0]?.id) {
    await prisma.$executeRaw`
      INSERT INTO user_role (id, tenant_id, user_id, role_id, assigned_at)
      VALUES (
        ${stableUuid('demo-run-checkin-user-role')}::uuid,
        ${DEMO_RUN_TENANT_ID}::uuid,
        ${reviewerId}::uuid,
        ${roleId}::uuid,
        NOW()
      )
    `;
  }
}

async function ensureAppUser(roleId: string): Promise<void> {
  const existing = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT id::text AS id FROM app_user WHERE cognito_sub = 'demo-run-seed-user' LIMIT 1`,
  );

  let operatorId = existing[0]?.id;
  if (operatorId) {
    await prisma.$executeRaw`
      UPDATE app_user SET
        tenant_id = ${DEMO_RUN_TENANT_ID}::uuid,
        email = 'demo-run@medexa.local',
        display_name = 'Demo Run Operator',
        status = 'ACTIVE',
        updated_at = NOW()
      WHERE id = ${operatorId}::uuid
    `;
  } else {
    operatorId = DEMO_RUN_APP_USER_ID;
    await prisma.$executeRaw`
      INSERT INTO app_user (
        id, tenant_id, cognito_sub, email, display_name, status,
        mfa_enabled, created_by, updated_by, created_at, updated_at
      )
      VALUES (
        ${operatorId}::uuid,
        ${DEMO_RUN_TENANT_ID}::uuid,
        'demo-run-seed-user',
        'demo-run@medexa.local',
        'Demo Run Operator',
        'ACTIVE',
        false,
        'seed:demo-run',
        'seed:demo-run',
        NOW(),
        NOW()
      )
    `;
  }

  const mapping = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT id::text AS id FROM user_role
     WHERE tenant_id = $1::uuid AND user_id = $2::uuid AND role_id = $3::uuid LIMIT 1`,
    DEMO_RUN_TENANT_ID,
    operatorId,
    roleId,
  );
  if (!mapping[0]?.id) {
    await prisma.$executeRaw`
      INSERT INTO user_role (id, tenant_id, user_id, role_id, assigned_at)
      VALUES (
        ${stableUuid('demo-run-app-user-role')}::uuid,
        ${DEMO_RUN_TENANT_ID}::uuid,
        ${operatorId}::uuid,
        ${roleId}::uuid,
        NOW()
      )
    `;
  }
}

async function ensurePayer(): Promise<string> {
  const existing = await prisma.payer.findFirst({
    where: { payerCode: DEMO_RUN_PAYER_CODE },
    select: { id: true },
  });
  if (existing) return existing.id;

  const created = await prisma.payer.create({
    data: {
      payerCode: DEMO_RUN_PAYER_CODE,
      name: 'NextCare Demo',
      license: 'INS-NC-DEMO',
      type: 'INSURANCE',
      active: true,
    },
    select: { id: true },
  });
  return created.id;
}

async function ensureDictCodes(): Promise<void> {
  await prisma.dictCpt.upsert({
    where: { code: '99213' },
    create: { code: '99213', description: 'Office visit, established patient', active: true },
    update: { description: 'Office visit, established patient', active: true },
  });
  await prisma.dictIcd10cm.upsert({
    where: { code: 'J02.9' },
    create: { code: 'J02.9', description: 'Acute pharyngitis, unspecified', active: true },
    update: { description: 'Acute pharyngitis, unspecified', active: true },
  });
}

/** Demo CPT 99213 — without this, PreauthAgent returns RULE_NOT_AVAILABLE for all live-pipeline scenarios. */
async function ensurePriorAuthPolicies(): Promise<void> {
  const rows = [
    {
      payer: DEMO_RUN_PAYER_CODE,
      policyRef: 'NEXTCARE-DEMO-99213',
    },
    {
      payer: '',
      policyRef: 'GLOBAL-DEMO-99213',
    },
  ] as const;

  for (const row of rows) {
    await prisma.priorAuthPolicy.upsert({
      where: {
        uniq_prior_auth_policy_payer_service: {
          payer: row.payer,
          serviceCode: '99213',
        },
      },
      create: {
        payer: row.payer,
        serviceCode: '99213',
        serviceLabel: 'Office visit, established patient',
        requirement: 'Required',
        requiredDocs: ['Clinical notes'],
        policyRef: row.policyRef,
        status: 'ACTIVE',
      },
      update: {
        serviceLabel: 'Office visit, established patient',
        requirement: 'Required',
        requiredDocs: ['Clinical notes'],
        policyRef: row.policyRef,
        status: 'ACTIVE',
        deletedAt: null,
      },
    });
  }
}

async function seedPatient(
  profile: (typeof DEMO_PATIENT_PROFILES)[number],
  payerId: string,
  patientId: string,
  coverageId: string,
): Promise<void> {
  const emiratesHash = hashValue(profile.emiratesId);
  const emiratesEnc = encryptPhi(profile.emiratesId);
  const nameEnc = encryptPhi(profile.patientName);
  const memberHash = hashValue(profile.memberId);
  const memberEnc = encryptPhi(profile.memberId);

  const existingPatient = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT id::text AS id FROM patient WHERE tenant_id = $1::uuid AND emirates_id_hash = $2 LIMIT 1`,
    DEMO_RUN_TENANT_ID,
    emiratesHash,
  );
  const resolvedPatientId = existingPatient[0]?.id ?? patientId;

  if (existingPatient[0]?.id) {
    await prisma.$executeRaw`
      UPDATE patient SET
        mrn = ${profile.mrn},
        emirates_id = ${profile.emiratesId},
        full_name = ${profile.patientName},
        emirates_id_enc = ${emiratesEnc},
        full_name_enc = ${nameEnc},
        gender = ${profile.gender},
        date_of_birth = ${profile.dateOfBirth}::date,
        updated_at = NOW()
      WHERE id = ${resolvedPatientId}::uuid
    `;
  } else {
    await prisma.$executeRaw`
      INSERT INTO patient (
        id, tenant_id, mrn, emirates_id, full_name, emirates_id_enc, emirates_id_hash, full_name_enc,
        gender, date_of_birth, nationality, source, created_by, updated_by, created_at, updated_at
      )
      VALUES (
        ${patientId}::uuid,
        ${DEMO_RUN_TENANT_ID}::uuid,
        ${profile.mrn},
        ${profile.emiratesId},
        ${profile.patientName},
        ${emiratesEnc},
        ${emiratesHash},
        ${nameEnc},
        ${profile.gender},
        ${profile.dateOfBirth}::date,
        'AE',
        'DEMO_RUN',
        'seed',
        'seed',
        NOW(),
        NOW()
      )
    `;
  }

  const existingCoverage = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT id::text AS id FROM coverage
     WHERE tenant_id = $1::uuid AND payer_id = $2::uuid AND member_id_hash = $3 LIMIT 1`,
    DEMO_RUN_TENANT_ID,
    payerId,
    memberHash,
  );
  const resolvedCoverageId = existingCoverage[0]?.id ?? coverageId;

  if (existingCoverage[0]?.id) {
    await prisma.$executeRaw`
      UPDATE coverage SET
        patient_id = ${resolvedPatientId}::uuid,
        member_id = ${profile.memberId},
        member_id_enc = ${memberEnc},
        plan_name = ${'DEMO-' + profile.key},
        updated_at = NOW()
      WHERE id = ${resolvedCoverageId}::uuid
    `;
  } else {
    await prisma.$executeRaw`
      INSERT INTO coverage (
        id, tenant_id, payer_id, patient_id, member_id, member_id_enc, member_id_hash,
        plan_name, network_status, status, effective_from, effective_to,
        created_by, updated_by, created_at, updated_at
      )
      VALUES (
        ${coverageId}::uuid,
        ${DEMO_RUN_TENANT_ID}::uuid,
        ${payerId}::uuid,
        ${resolvedPatientId}::uuid,
        ${profile.memberId},
        ${memberEnc},
        ${memberHash},
        ${'DEMO-' + profile.key},
        'IN_NETWORK',
        'ACTIVE',
        DATE '2026-01-01',
        DATE '2026-12-31',
        'seed',
        'seed',
        NOW(),
        NOW()
      )
    `;
  }

  console.log(`  ${profile.key}: ${profile.patientName} (${profile.emiratesId})`);
}

async function ensureFacility(): Promise<void> {
  const existing = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT id::text AS id FROM facility WHERE tenant_id = $1::uuid AND code = $2 LIMIT 1`,
    DEMO_RUN_TENANT_ID,
    DEMO_RUN_FACILITY_ID,
  );
  if (existing[0]?.id) {
    await prisma.$executeRaw`
      UPDATE facility SET name = 'Demo Run Clinic', active = true, updated_at = NOW()
      WHERE id = ${existing[0].id}::uuid
    `;
    return;
  }
  await prisma.$executeRaw`
    INSERT INTO facility (id, tenant_id, code, name, active, created_at, updated_at)
    VALUES (
      ${stableUuid('demo-run-facility')}::uuid,
      ${DEMO_RUN_TENANT_ID}::uuid,
      ${DEMO_RUN_FACILITY_ID},
      'Demo Run Clinic',
      true,
      NOW(),
      NOW()
    )
  `;
}

async function ensureDemoRules(): Promise<{ eligRuleId: string; paRuleId: string }> {
  const eligRuleId = stableUuid('demo-rule-elig-001');
  const paRuleId = stableUuid('demo-rule-pa-001');

  await prisma.$executeRaw`
    INSERT INTO rule (
      id, tenant_id, code, source, payer, workflow_step, scope, condition, handling,
      provenance, status, procedure_codes, effective_from, created_at, updated_at
    )
    VALUES (
      ${eligRuleId}::uuid,
      ${DEMO_RUN_TENANT_ID}::uuid,
      'DEMO-ELIG-001',
      'Medexa',
      ${DEMO_RUN_PAYER_CODE},
      'Eligibility',
      'Tenant',
      '',
      'Pass if eligible',
      'Seeded for demo run',
      'Active',
      ARRAY['99213']::text[],
      '2026-01-01'::date,
      NOW(),
      NOW()
    )
    ON CONFLICT (tenant_id, code) DO UPDATE SET
      status = 'Active',
      handling = EXCLUDED.handling,
      updated_at = NOW()
  `;

  await prisma.$executeRaw`
    INSERT INTO rule (
      id, tenant_id, code, source, payer, workflow_step, scope, condition, handling,
      provenance, status, procedure_codes, effective_from, created_at, updated_at
    )
    VALUES (
      ${paRuleId}::uuid,
      ${DEMO_RUN_TENANT_ID}::uuid,
      'DEMO-PA-001',
      'Medexa',
      ${DEMO_RUN_PAYER_CODE},
      'Pre-Authorization',
      'Tenant',
      '',
      'Flag for review when auth required',
      'Seeded for demo run',
      'Active',
      ARRAY['99213']::text[],
      '2026-01-01'::date,
      NOW(),
      NOW()
    )
    ON CONFLICT (tenant_id, code) DO UPDATE SET
      status = 'Active',
      handling = EXCLUDED.handling,
      updated_at = NOW()
  `;

  return { eligRuleId, paRuleId };
}

async function ensureDemoRuleVersions(eligRuleId: string, paRuleId: string): Promise<void> {
  const eligVersionId = stableUuid('demo-rule-version-elig-001-v1');
  const paVersionId = stableUuid('demo-rule-version-pa-001-v1');

  await prisma.$executeRaw`
    INSERT INTO rule_version (
      id, rule_id, version, ruleset_version, effective_date, condition, outcome,
      reason_code, text, created_at
    )
    VALUES (
      ${eligVersionId}::uuid,
      ${eligRuleId}::uuid,
      1,
      '1.0.0',
      '2026-01-01'::date,
      '',
      'Pass',
      'ELIGIBLE',
      'Coverage active for procedure',
      NOW()
    )
    ON CONFLICT (rule_id, version) DO UPDATE SET
      outcome = EXCLUDED.outcome,
      reason_code = EXCLUDED.reason_code,
      text = EXCLUDED.text
  `;

  await prisma.$executeRaw`
    INSERT INTO rule_version (
      id, rule_id, version, ruleset_version, effective_date, condition, outcome,
      reason_code, text, created_at
    )
    VALUES (
      ${paVersionId}::uuid,
      ${paRuleId}::uuid,
      1,
      '1.0.0',
      '2026-01-01'::date,
      '',
      'Pass',
      'AUTH_APPROVED',
      'Pre-authorization approved for medical necessity',
      NOW()
    )
    ON CONFLICT (rule_id, version) DO UPDATE SET
      outcome = EXCLUDED.outcome,
      reason_code = EXCLUDED.reason_code,
      text = EXCLUDED.text
  `;
}

async function ensureDemoBrvrRules(): Promise<void> {
  const brvrRules = [
    {
      eclVrId: 'ECL-VR-017',
      object: 'Diagnosis',
      element: 'Type',
      rule: 'A claim must have exactly one Principal Diagnosis.',
      transactions: JSON.stringify(['Claim.Submission']),
      local: true,
    },
    {
      eclVrId: 'ECL-VR-014',
      object: 'Claim',
      element: 'Gross',
      rule: 'Gross amount must be greater than or equal to PatientShare + Net.',
      transactions: JSON.stringify(['Claim.Submission']),
      local: true,
    },
    {
      eclVrId: 'ECL-VR-043',
      object: 'Activity',
      element: 'Clinician',
      rule: 'Clinician ID must be a valid DHA license format.',
      transactions: JSON.stringify(['Claim.Submission']),
      local: true,
    },
  ];

  for (const r of brvrRules) {
    const id = stableUuid(`demo-brvr-${r.eclVrId}`);
    await prisma.$executeRaw`
      INSERT INTO brvr_rule (id, ecl_vr_id, object, element, rule, transactions, local, created_at, updated_at)
      VALUES (
        ${id}::uuid,
        ${r.eclVrId},
        ${r.object},
        ${r.element},
        ${r.rule},
        ${r.transactions}::jsonb,
        ${r.local},
        NOW(),
        NOW()
      )
      ON CONFLICT (ecl_vr_id) DO UPDATE SET
        object = EXCLUDED.object,
        element = EXCLUDED.element,
        rule = EXCLUDED.rule,
        transactions = EXCLUDED.transactions,
        local = EXCLUDED.local,
        updated_at = NOW()
    `;
  }
}

async function main(): Promise<void> {
  console.log('Demo-run seed (patients + coverage + rules catalog)');
  await ensureTenant();
  await ensureFacility();
  const roleId = await ensureEligibilityRole();
  await ensureCheckInReviewer(roleId);
  await ensureAppUser(roleId);
  await ensureDictCodes();
  await ensurePriorAuthPolicies();
  const payerId = await ensurePayer();

  const { eligRuleId, paRuleId } = await ensureDemoRules();
  await ensureDemoRuleVersions(eligRuleId, paRuleId);
  await ensureDemoBrvrRules();

  for (const profile of DEMO_PATIENT_PROFILES) {
    const patientId = stableUuid(`demo-patient-${profile.key}`);
    const coverageId = stableUuid(`demo-coverage-${profile.key}`);
    await seedPatient(profile, payerId, patientId, coverageId);
  }

  console.log('Done.');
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
