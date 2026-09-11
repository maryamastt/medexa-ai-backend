/**
 * Minimal local foundation seed — Tenant, Facility, AppUser (clinician), Patient, Encounter.
 * Idempotent via stable UUIDs + upsert. No CPT/ICD/DRG dictionary rows.
 *
 * Run:
 *   npm run prisma:seed
 *   npm run seed
 *   npx prisma db seed
 */
import 'dotenv/config';
import { EncounterType, PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { encryptPhi } from '../src/infrastructure/database/phi-crypto';
import { hashValue } from '../src/modules/patients/utils/emirates-id.util';
import { seedPriorAuthPolicy } from './seeds/prior-auth-policy.seed';
import { seedPreauthSimulation } from './seeds/preauth-simulation.seed';

/** Stable IDs so local API tests can hard-reference them. */
export const SEED = {
  tenantId: '11111111-1111-4111-8111-111111111111',
  facilityId: '22222222-2222-4222-8222-222222222222',
  clinicianId: '33333333-3333-4333-8333-333333333333',
  patientId: '44444444-4444-4444-8444-444444444444',
  encounterId: '55555555-5555-4555-8555-555555555555',
  tenantSlug: 'local-dev',
  tenantName: 'Local Dev Clinic Tenant',
  facilityCode: 'LOCAL-CLINIC-001',
  facilityName: 'Local Dev Outpatient Clinic',
  clinicianEmail: 'clinician.fake@medexa.local',
  clinicianSub: 'local-dev-clinician',
  clinicianDisplayName: 'Dr Fake Clinician',
  /** Clearly synthetic Emirates ID — not a real person. */
  emiratesId: '784-1990-0000001-9',
  patientMrn: 'MRN-LOCAL-FAKE-001',
  patientName: 'TEST Patient LocalDev',
} as const;

const databaseUrl =
  process.env.DATABASE_URL ?? 'postgresql://medexa:medexa@localhost:5432/medexa';
const pool = new Pool({ connectionString: databaseUrl });
const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });

const ACTOR = 'prisma-seed';

async function seedTenant() {
  const now = new Date();
  const tenant = await prisma.tenant.upsert({
    where: { id: SEED.tenantId },
    create: {
      id: SEED.tenantId,
      name: SEED.tenantName,
      slug: SEED.tenantSlug,
      status: 'ACTIVE',
      facilityLicense: 'DHA-F-LOCAL-0001',
      region: 'me-central-1',
      settings: { seed: true, env: 'local' },
      createdAt: now,
      updatedAt: now,
    },
    update: {
      name: SEED.tenantName,
      slug: SEED.tenantSlug,
      status: 'ACTIVE',
      facilityLicense: 'DHA-F-LOCAL-0001',
      region: 'me-central-1',
      settings: { seed: true, env: 'local' },
    },
  });
  console.log(`tenant  ${tenant.id}  slug=${tenant.slug}`);
  return tenant;
}

async function seedFacility(tenantId: string) {
  const now = new Date();
  const facility = await prisma.facility.upsert({
    where: {
      uniq_facility_tenant_code: { tenantId, code: SEED.facilityCode },
    },
    create: {
      id: SEED.facilityId,
      tenantId,
      code: SEED.facilityCode,
      name: SEED.facilityName,
      active: true,
      createdAt: now,
      updatedAt: now,
    },
    update: {
      name: SEED.facilityName,
      active: true,
    },
  });
  console.log(`facility ${facility.id}  code=${facility.code}`);
  return facility;
}

async function seedClinician(tenantId: string) {
  const now = new Date();
  const user = await prisma.appUser.upsert({
    where: { cognitoSub: SEED.clinicianSub },
    create: {
      id: SEED.clinicianId,
      tenantId,
      cognitoSub: SEED.clinicianSub,
      email: SEED.clinicianEmail,
      displayName: SEED.clinicianDisplayName,
      status: 'ACTIVE',
      mfaEnabled: false,
      createdBy: ACTOR,
      updatedBy: ACTOR,
      createdAt: now,
      updatedAt: now,
    },
    update: {
      tenantId,
      email: SEED.clinicianEmail,
      displayName: SEED.clinicianDisplayName,
        status: 'ACTIVE',
      updatedBy: ACTOR,
    },
  });
  console.log(`appUser ${user.id}  email=${user.email}`);
  return user;
}

async function seedPatient(tenantId: string) {
  const now = new Date();
  const emiratesIdHash = hashValue(SEED.emiratesId);
  const emiratesIdEnc = encryptPhi(SEED.emiratesId);
  const fullNameEnc = encryptPhi(SEED.patientName);

  if (!emiratesIdEnc || !fullNameEnc) {
    throw new Error('Failed to encrypt synthetic patient PHI for seed');
  }

  const existing = await prisma.patient.findUnique({
    where: {
      uniq_patient_tenant_emirates_id_hash: { tenantId, emiratesIdHash },
    },
  });

  const patient = existing
    ? await prisma.patient.update({
        where: { id: existing.id },
        data: {
          mrn: SEED.patientMrn,
          emiratesIdEnc,
          fullNameEnc,
          emiratesId: SEED.emiratesId,
          fullName: SEED.patientName,
          gender: 'Unknown',
          nationality: 'AE',
          source: 'SEED',
          dateOfBirth: new Date('1990-01-15'),
          contactEmail: 'patient.fake@medexa.local',
          updatedBy: ACTOR,
        },
      })
    : await prisma.patient.create({
        data: {
          id: SEED.patientId,
          tenantId,
          mrn: SEED.patientMrn,
          emiratesIdEnc,
          emiratesIdHash,
          fullNameEnc,
          emiratesId: SEED.emiratesId,
          fullName: SEED.patientName,
          gender: 'Unknown',
          nationality: 'AE',
          source: 'SEED',
          dateOfBirth: new Date('1990-01-15'),
          contactEmail: 'patient.fake@medexa.local',
          createdBy: ACTOR,
          updatedBy: ACTOR,
          createdAt: now,
          updatedAt: now,
        },
      });

  console.log(`patient ${patient.id}  mrn=${patient.mrn}`);
  return patient;
}

async function seedEncounter(tenantId: string) {
  const now = new Date();
  const encounter = await prisma.encounter.upsert({
    where: { id: SEED.encounterId },
    create: {
      id: SEED.encounterId,
      tenantId,
      facilityId: SEED.facilityId,
      patientId: SEED.patientId,
      clinicianId: SEED.clinicianId,
      encounterType: EncounterType.Outpatient,
      startAt: now,
      createdBy: ACTOR,
      updatedBy: ACTOR,
      createdAt: now,
      updatedAt: now,
    },
    update: {
      tenantId,
      facilityId: SEED.facilityId,
      patientId: SEED.patientId,
      clinicianId: SEED.clinicianId,
      encounterType: EncounterType.Outpatient,
      updatedBy: ACTOR,
    },
  });
  console.log(`encounter ${encounter.id}  type=${encounter.encounterType}`);
  return encounter;
}

async function main(): Promise<void> {
  console.log(`Seeding foundation data → ${databaseUrl.replace(/:[^:@/]+@/, ':***@')}`);
  const tenant = await seedTenant();
  await seedFacility(tenant.id);
  await seedClinician(tenant.id);
  await seedPatient(tenant.id);
  await seedEncounter(tenant.id);
  // WP-62 reference data. Global, not tenant-scoped: the policy table is the
  // same lookup for every tenant, and without it every determination in the
  // system resolves to UnableToDetermine.
  await seedPriorAuthPolicy(prisma);
  // Scenario fixtures for the manual simulation — one patient, three payers,
  // two of which publish overrides. Kept apart from the policy table above:
  // that is reference data, this is a demo.
  await seedPreauthSimulation(prisma);
  console.log(
    'Foundation seed complete (tenant, facility, clinician, patient, encounter, prior-auth policy).',
  );
}

const isDirectRun =
  typeof require !== 'undefined' &&
  typeof module !== 'undefined' &&
  require.main === module;

if (isDirectRun) {
main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
}
