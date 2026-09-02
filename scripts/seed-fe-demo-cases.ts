/**
 * Seed demo Claim Submission cases for FE integration (CLM-1009 / 1020 / 1024).
 * Compatible with shared tenant table (requires `slug`).
 *
 * Run: npx ts-node --transpile-only scripts/seed-fe-demo-cases.ts
 */
import { randomUUID } from 'crypto';
import {
  CaseStatus,
  CaseSubmissionStatus,
  DiagnosisType,
  EligibilityOutcome,
  Prisma,
  PrismaClient,
} from '@prisma/client';
import { ClaimAssemblyService } from '../src/modules/claim-submission/services/claim-assembly.service';
import { BrvrScrubService } from '../src/modules/claim-submission/services/brvr-scrub.service';
import {
  encryptField,
  hashValue,
} from '../src/modules/patients/utils/emirates-id.util';

function bytes(buf: Buffer): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return copy;
}

const DEMO = [
  {
    caseId: '15463a8d-493f-48df-9879-65c79b86e335',
    claimId: 'CLM-1009',
    patientName: 'Huda Al Kaabi',
    clinicianId: 'DHA-P-1234567',
    netAed: 150,
  },
  {
    caseId: '39ce8ed3-618a-489d-9b8f-5737fa4e0d56',
    claimId: 'CLM-1020',
    patientName: 'Jassim Al Blooshi',
    clinicianId: 'DHA-P-1234567',
    netAed: 150,
  },
  {
    caseId: '20fd1674-3d9b-48f9-9ab5-f9e85dc9d080',
    claimId: 'CLM-1024',
    patientName: 'Hamdan Al Suwaidi',
    clinicianId: 'DR-BAD',
    netAed: 150,
  },
] as const;

async function ensureTenant(prisma: PrismaClient): Promise<string> {
  const existing = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT id::text AS id FROM tenant WHERE slug = 'fe-demo' LIMIT 1`,
  );
  if (existing[0]?.id) return existing[0].id;

  const id = randomUUID();
  await prisma.$executeRawUnsafe(
    `INSERT INTO tenant (id, name, slug, facility_license, status, region, settings, created_at, updated_at)
     VALUES ($1::uuid, $2, $3, $4, $5, $6, $7::jsonb, NOW(), NOW())`,
    id,
    'FE Demo Tenant',
    'fe-demo',
    'DHA-F-0001009',
    'Active',
    'me-central-1',
    '{}',
  );
  return id;
}

async function ensurePayer(prisma: PrismaClient): Promise<string> {
  const existing = await prisma.$queryRawUnsafe<{ id: string }[]>(
    `SELECT id::text AS id FROM payer WHERE payer_code = 'FE-DEMO' LIMIT 1`,
  );
  if (existing[0]?.id) return existing[0].id;

  const id = randomUUID();
  await prisma.$executeRawUnsafe(
    `INSERT INTO payer (id, payer_code, name, license, type, active, created_at, updated_at)
     VALUES ($1::uuid, $2, $3, $4, $5, true, NOW(), NOW())`,
    id,
    'FE-DEMO',
    'FE Demo Payer',
    'INS-FE-001',
    'Insurance',
  );
  return id;
}

async function ensureDemoUser(prisma: PrismaClient, tenantId: string): Promise<string> {
  const user = await prisma.appUser.upsert({
    where: { cognitoSub: 'fe-demo-clinician' },
    create: {
      tenantId,
      cognitoSub: 'fe-demo-clinician',
      email: 'fe.demo.clinician@medexa.local',
      displayName: 'FE Demo Clinician',
      status: 'ACTIVE',
      createdBy: 'fe-seed',
      updatedBy: 'fe-seed',
    },
    update: {
      tenantId,
      status: 'ACTIVE',
      updatedBy: 'fe-seed',
    },
    select: { id: true },
  });
  return user.id;
}

async function seedOne(
  prisma: PrismaClient,
  assembly: ClaimAssemblyService,
  scrub: BrvrScrubService,
  demo: (typeof DEMO)[number],
  tenantId: string,
  payerId: string,
  checkedInById: string,
) {
  const existing = await prisma.case.findUnique({ where: { id: demo.caseId } });
  if (existing) {
    const sub = await assembly.latestSubmission(demo.caseId, tenantId);
    if (!sub) {
      await assembly.assembleClaimSubmission(demo.caseId, 'fe-seed', tenantId);
    }
    console.log(`exists ${demo.claimId} → ${demo.caseId}`);
    return;
  }

  const emiratesId = `784-1990-${demo.claimId.replace(/\D/g, '').padStart(7, '0').slice(-7)}-1`;
  const patient = await prisma.patient.create({
    data: {
      tenantId,
      mrn: `MRN-${demo.claimId}`,
      emiratesId,
      emiratesIdEnc: bytes(encryptField(emiratesId)),
      emiratesIdHash: hashValue(emiratesId),
      fullName: demo.patientName,
      fullNameEnc: bytes(encryptField(demo.patientName)),
      source: 'HIS_INGEST',
      createdBy: 'fe-seed',
      updatedBy: 'fe-seed',
    },
  });

  const coverage = await prisma.coverage.create({
    data: {
      tenantId,
      patientId: patient.id,
      payerId,
      memberId: `MEM-${demo.claimId}`,
      memberIdEnc: bytes(encryptField(`MEM-${demo.claimId}`)),
      memberIdHash: hashValue(`member:${tenantId}:${demo.claimId}`),
      status: 'ACTIVE',
      createdBy: 'fe-seed',
      updatedBy: 'fe-seed',
    },
  });

  const now = new Date();
  const visit = await prisma.visit.create({
    data: {
      tenantId,
      patientId: patient.id,
      facilityId: 'DHA-F-0001009',
      department: 'OPD',
      visitType: 'OUTPATIENT',
      checkedInAt: now,
      checkedInById,
      coverageId: coverage.id,
      eligibilityState: EligibilityOutcome.Eligible,
      requestedCptCode: '99213',
      serviceDescription: 'Office visit',
      benefitCategory: 'Outpatient',
      createdBy: 'fe-seed',
      updatedBy: 'fe-seed',
    },
  });

  const encounter = await prisma.encounter.create({
    data: {
      tenantId,
      patientId: patient.id,
      visitId: visit.id,
      coverageId: coverage.id,
      facilityId: 'DHA-F-0001009',
      clinicianId: demo.clinicianId,
      startAt: now,
      createdBy: 'fe-seed',
      updatedBy: 'fe-seed',
    },
  });

  const note = await prisma.consultationNote.create({
    data: {
      tenantId,
      visitId: visit.id,
      encounterId: encounter.id,
      status: 'SIGNED',
      signedAt: now,
      signedById: checkedInById,
      signerLicenceId: demo.clinicianId,
      createdBy: 'fe-seed',
      updatedBy: 'fe-seed',
    },
  });

  await prisma.case.create({
    data: {
      id: demo.caseId,
      tenantId,
      caseRef: demo.claimId,
      payerId,
      coverageId: coverage.id,
      visitId: visit.id,
      patientId: patient.id,
      encounterId: encounter.id,
      status: CaseStatus.Approved,
      submissionStatus: CaseSubmissionStatus.NotReady,
      consultationNoteId: note.id,
      serviceSummary: `${demo.patientName} - 99213`,
      workflowStep: 'Claim Submission',
      riskLevel: 'LOW',
      readinessScore: 100,
      agentDecision: 'SUBMIT',
      agentExplanation: 'Seeded for FE claim submission demo.',
      slaMinutesRemaining: 1440,
      createdBy: 'fe-seed',
      updatedBy: 'fe-seed',
    },
  });

  await prisma.diagnosis.create({
    data: {
      tenantId,
      caseId: demo.caseId,
      code: 'J02.9',
      description: 'Pharyngitis',
      type: DiagnosisType.Principal,
      isPrimary: true,
      ordinal: 1,
      createdBy: 'fe-seed',
      updatedBy: 'fe-seed',
    },
  });

  const netAed = new Prisma.Decimal(demo.netAed);
  await prisma.serviceLine.create({
    data: {
      tenantId,
      encounterId: encounter.id,
      caseId: demo.caseId,
      activityId: `ACT-${demo.claimId}`,
      code: '99213',
      description: 'Office visit',
      netAed,
      requestedAmountAed: netAed,
      clinicianId: demo.clinicianId,
      docReady: true,
      createdBy: 'fe-seed',
      updatedBy: 'fe-seed',
    },
  });

  await scrub.ensureMockBrvrRules();
  await assembly.assembleClaimSubmission(demo.caseId, 'fe-seed', tenantId);
  console.log(`seeded ${demo.claimId} → ${demo.caseId}`);
}

async function main() {
  const prisma = new PrismaClient();
  const assembly = new ClaimAssemblyService(prisma as never);
  const auditWriter = { append: async () => ({}) } as never;
  const scrub = new BrvrScrubService(prisma as never, auditWriter);

  await prisma.$connect();
  await scrub.ensureMockBrvrRules();

  const tenantId = await ensureTenant(prisma);
  const payerId = await ensurePayer(prisma);
  const checkedInById = await ensureDemoUser(prisma, tenantId);

  for (const demo of DEMO) {
    await seedOne(prisma, assembly, scrub, demo, tenantId, payerId, checkedInById);
  }

  await prisma.$disconnect();
  console.log('done');
}

main().catch(async (err) => {
  console.error(err);
  process.exit(1);
});
