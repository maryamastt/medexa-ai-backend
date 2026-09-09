/**
 * One-off E2E prep for Ambient Listening — does NOT change prisma/seed.ts data shape.
 * Grants clinician role, creates Eligible Visit, links seeded Encounter.
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

/** Same stable IDs as prisma/seed.ts — duplicated to avoid importing seed side effects. */
const SEED = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  facilityId: '22222222-2222-4222-8222-222222222222',
  clinicianId: '33333333-3333-4333-8333-333333333333',
  patientId: '44444444-4444-4444-8444-444444444444',
  encounterId: '55555555-5555-4555-8555-555555555555',
} as const;

const VISIT_ID = '66666666-6666-4666-8666-666666666666';
const ROLE_ID = '77777777-7777-4777-8777-777777777777';

const CLINICIAN_SCOPES = [
  'clinical:read',
  'clinical:write',
  'clinical:sign',
  'notes:read',
  'eligibility:read',
  'eligibility:run',
  'eligibility:bypass',
  'document:read',
  'document:write',
  'VIEW_PATIENT',
];

const databaseUrl =
  process.env.DATABASE_URL ?? 'postgresql://medexa:medexa@localhost:5432/medexa';
const pool = new Pool({ connectionString: databaseUrl });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

async function main() {
  const now = new Date();

  const role = await prisma.role.upsert({
    where: { key: 'clinician' },
    create: {
      id: ROLE_ID,
      key: 'clinician',
      name: 'clinician',
      description: 'E2E clinician role',
      scopes: CLINICIAN_SCOPES,
      isSystem: true,
    },
    update: {
      name: 'clinician',
      scopes: CLINICIAN_SCOPES,
    },
  });
  console.log(`role ${role.id} key=${role.key}`);

  const userRole = await prisma.userRole.upsert({
    where: {
      uniq_user_role: {
        tenantId: SEED.tenantId,
        userId: SEED.clinicianId,
        roleId: role.id,
      },
    },
    create: {
      tenantId: SEED.tenantId,
      userId: SEED.clinicianId,
      roleId: role.id,
      assignedAt: now,
    },
    update: {},
  });
  console.log(`userRole ${userRole.id}`);

  const visit = await prisma.visit.upsert({
    where: { id: VISIT_ID },
    create: {
      id: VISIT_ID,
      tenantId: SEED.tenantId,
      patientId: SEED.patientId,
      facilityId: SEED.facilityId,
      department: 'General Practice',
      visitType: 'OUTPATIENT',
      checkedInAt: now,
      checkedInById: SEED.clinicianId,
      eligibilityState: 'Eligible',
      createdBy: 'e2e-ambient-prep',
      updatedBy: 'e2e-ambient-prep',
      createdAt: now,
      updatedAt: now,
    },
    update: {
      eligibilityState: 'Eligible',
      patientId: SEED.patientId,
      facilityId: SEED.facilityId,
      updatedBy: 'e2e-ambient-prep',
    },
  });
  console.log(`visit ${visit.id} eligibility=${visit.eligibilityState}`);

  const encounter = await prisma.encounter.update({
    where: { id: SEED.encounterId },
    data: {
      visitId: visit.id,
      patientId: SEED.patientId,
      facilityId: SEED.facilityId,
      clinicianId: SEED.clinicianId,
      attestedAt: null,
      updatedBy: 'e2e-ambient-prep',
    },
  });
  console.log(`encounter ${encounter.id} visitId=${encounter.visitId}`);

  const closed = await prisma.scribeSession.updateMany({
    where: {
      encounterId: SEED.encounterId,
      status: 'ACTIVE',
      deletedAt: null,
    },
    data: { status: 'CANCELLED', updatedBy: 'e2e-ambient-prep' },
  });
  console.log(`cancelledActiveSessions=${closed.count}`);
  console.log('E2E ambient prep complete');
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
