/**
 * Seed four demo-run patients + coverage for tenant 00000000-0000-4000-8000-000000000001.
 * Run: npm run seed:demo-run
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import {
  encryptField,
  hashValue,
} from '../../patients/utils/emirates-id.util';
import {
  DEMO_RUN_APP_USER_ID,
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

async function ensureAppUser(): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO app_user (id, tenant_id, cognito_sub, email, display_name, status, created_at, updated_at)
    VALUES (
      ${DEMO_RUN_APP_USER_ID}::uuid,
      ${DEMO_RUN_TENANT_ID}::uuid,
      'demo-run-seed-user',
      'demo-run@medexa.local',
      'Demo Run Operator',
      'ACTIVE',
      NOW(),
      NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      email = EXCLUDED.email,
      display_name = EXCLUDED.display_name,
      updated_at = NOW()
  `;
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

async function seedPatient(
  profile: (typeof DEMO_PATIENT_PROFILES)[number],
  payerId: string,
  patientId: string,
  coverageId: string,
): Promise<void> {
  const emiratesHash = hashValue(profile.emiratesId);
  const emiratesEnc = encryptField(profile.emiratesId);
  const nameEnc = encryptField(profile.patientName);
  const memberHash = hashValue(profile.memberId);
  const memberEnc = encryptField(profile.memberId);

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
        emirates_id_enc = ${emiratesEnc},
        full_name_enc = ${nameEnc},
        gender = ${profile.gender},
        updated_at = NOW()
      WHERE id = ${resolvedPatientId}::uuid
    `;
  } else {
    await prisma.$executeRaw`
      INSERT INTO patient (
        id, tenant_id, mrn, emirates_id_enc, emirates_id_hash, full_name_enc,
        gender, nationality, source, created_by, updated_by, created_at, updated_at
      )
      VALUES (
        ${patientId}::uuid,
        ${DEMO_RUN_TENANT_ID}::uuid,
        ${profile.mrn},
        ${emiratesEnc},
        ${emiratesHash},
        ${nameEnc},
        ${profile.gender},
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
        member_id_enc = ${memberEnc},
        plan_name = ${'DEMO-' + profile.key},
        updated_at = NOW()
      WHERE id = ${resolvedCoverageId}::uuid
    `;
  } else {
    await prisma.$executeRaw`
      INSERT INTO coverage (
        id, tenant_id, payer_id, patient_id, member_id_enc, member_id_hash,
        plan_name, network_status, status, effective_from, effective_to,
        created_by, updated_by, created_at, updated_at
      )
      VALUES (
        ${coverageId}::uuid,
        ${DEMO_RUN_TENANT_ID}::uuid,
        ${payerId}::uuid,
        ${resolvedPatientId}::uuid,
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

function stableUuid(seed: string): string {
  const hex = seed.replace(/[^a-f0-9]/gi, '').padEnd(32, '0').slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

async function main(): Promise<void> {
  console.log('Demo-run seed (patients + coverage only)');
  await ensureTenant();
  await ensureAppUser();
  await ensureDictCodes();
  const payerId = await ensurePayer();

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
