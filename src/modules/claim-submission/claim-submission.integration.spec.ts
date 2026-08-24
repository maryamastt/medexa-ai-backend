import { Decimal } from '@prisma/client/runtime/library';
import {
  CaseStatus,
  ClaimSubmissionStatus,
  DiagnosisType,
  EligibilityOutcome,
  PrismaClient,
  ScrubSeverity,
} from '@prisma/client';
import { ClaimAssemblyService } from './services/claim-assembly.service';
import { BrvrScrubService } from './services/brvr-scrub.service';
import { MOCK_REGISTER_VERSION } from './constants/brvr.constants';

const databaseUrl = process.env.DATABASE_URL;

async function databaseReachable(): Promise<boolean> {
  if (!databaseUrl || process.env.RUN_DB_TESTS === '0') return false;
  const prisma = new PrismaClient();
  try {
    await prisma.$connect();
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  } finally {
    await prisma.$disconnect().catch(() => undefined);
  }
}

describe('WP-71 / WP-72 integration (optional DB)', () => {
  const prisma = new PrismaClient();
  const assembly = new ClaimAssemblyService(prisma as never);
  const scrub = new BrvrScrubService(prisma as never);
  const suffix = `${Date.now()}`;

  let tenantId: string;
  let caseId: string;
  let ready = false;

  beforeAll(async () => {
    ready = await databaseReachable();
    if (!ready) {
      console.warn('[wp71-72] DATABASE_URL unreachable — skipping integration tests');
      return;
    }
    await prisma.$connect();
    await scrub.ensureMockBrvrRules();

    try {
      const tenant = await prisma.tenant.create({
        data: { name: `wp71-${suffix}`, facilityLicense: 'DHA-F-0009999' },
      });
      tenantId = tenant.id;
    } catch (err) {
      console.warn(
        '[wp71-72] DATABASE_URL is a shared Django schema (tenant.slug required) — skipping integration tests',
        (err as Error).message,
      );
      ready = false;
      return;
    }

    const payer = await prisma.payer.create({
      data: { payerCode: `PAY-${suffix}`, name: 'WP71 Payer' },
    });

    const patient = await prisma.patient.create({
      data: {
        tenantId,
        mrn: `MRN-${suffix}`,
        emiratesId: '784-1990-1111111-1',
        fullName: 'Integration Patient',
      },
    });

    const encounter = await prisma.encounter.create({
      data: {
        tenantId,
        patientId: patient.id,
        startAt: new Date(),
      },
    });

    const visit = await prisma.visit.create({
      data: { tenantId, eligibilityState: EligibilityOutcome.Eligible },
    });

    const coverage = await prisma.coverage.create({
      data: { tenantId, payerId: payer.id, memberId: `MEM-${suffix}` },
    });

    const kase = await prisma.case.create({
      data: {
        tenantId,
        caseRef: `CASE-${suffix}`,
        payerId: payer.id,
        coverageId: coverage.id,
        visitId: visit.id,
        patientId: patient.id,
        encounterId: encounter.id,
        status: CaseStatus.Approved,
      },
    });
    caseId = kase.id;

    await prisma.diagnosis.create({
      data: {
        tenantId,
        caseId,
        code: 'J02.9',
        description: 'Pharyngitis',
        type: DiagnosisType.Principal,
        isPrimary: true,
        ordinal: 1,
      },
    });

    await prisma.serviceLine.create({
      data: {
        tenantId,
        caseId,
        activityId: 'ACT-1',
        code: '99213',
        description: 'Visit',
        netAed: new Decimal(150),
        clinicianId: 'DHA-P-1234567',
        docReady: true,
      },
    });
  });

  afterAll(async () => {
    if (!ready) return;
    await prisma.scrubFinding.deleteMany({ where: { tenantId } });
    await prisma.claimSubmission.deleteMany({ where: { tenantId } });
    await prisma.serviceLine.deleteMany({ where: { tenantId } });
    await prisma.diagnosis.deleteMany({ where: { tenantId } });
    await prisma.documentationQuery.deleteMany({ where: { tenantId } });
    await prisma.case.deleteMany({ where: { tenantId } });
    await prisma.encounter.deleteMany({ where: { tenantId } });
    await prisma.patient.deleteMany({ where: { tenantId } });
    await prisma.coverage.deleteMany({ where: { tenantId } });
    await prisma.visit.deleteMany({ where: { tenantId } });
    await prisma.payer.deleteMany({ where: { payerCode: { startsWith: 'PAY-' } } });
    await prisma.tenant.delete({ where: { id: tenantId } });
    await prisma.$disconnect();
  });

  it('assemble creates Scrubbing submission (WP-71)', async () => {
    if (!ready) return;
    const submission = await assembly.assembleClaimSubmission(caseId, 'tester', tenantId);
    expect(submission.status).toBe(ClaimSubmissionStatus.Scrubbing);
    expect(submission.claimId).toBe(`CASE-${suffix}`);
    expect(Number(submission.grossAed)).toBe(150);
  });

  it('assemble is idempotent while Scrubbing', async () => {
    if (!ready) return;
    const first = await assembly.assembleClaimSubmission(caseId, 'tester', tenantId);
    const second = await assembly.assembleClaimSubmission(caseId, 'tester', tenantId);
    expect(first.id).toBe(second.id);
  });

  it('scrub passes clean claim (WP-72)', async () => {
    if (!ready) return;
    const submission = await assembly.latestSubmission(caseId, tenantId);
    const result = await scrub.runScrub(submission!.id, 'tester');
    expect(result.passed).toBe(true);
    expect(result.registerVersion).toBe(MOCK_REGISTER_VERSION);
  });

  it('scrub flags invalid clinician (ECL-VR-043)', async () => {
    if (!ready) return;
    await prisma.serviceLine.updateMany({
      where: { caseId },
      data: { clinicianId: 'DR-BAD' },
    });
    const submission = await assembly.latestSubmission(caseId, tenantId);
    const result = await scrub.runScrub(submission!.id, 'tester');
    expect(result.passed).toBe(false);
    expect(result.blockers[0].ruleId).toBe('ECL-VR-043');
    expect(result.blockers[0].value).toBeNull();
    await prisma.serviceLine.updateMany({
      where: { caseId },
      data: { clinicianId: 'DHA-P-1234567' },
    });
  });

  it('rescrub replaces prior findings', async () => {
    if (!ready) return;
    await prisma.serviceLine.updateMany({
      where: { caseId },
      data: { clinicianId: 'DR-BAD' },
    });
    const submission = await assembly.latestSubmission(caseId, tenantId);
    await scrub.runScrub(submission!.id, 'tester');
    await prisma.serviceLine.updateMany({
      where: { caseId },
      data: { clinicianId: 'DHA-P-1234567' },
    });
    const second = await scrub.runScrub(submission!.id, 'tester');
    expect(second.passed).toBe(true);
    const count = await prisma.scrubFinding.count({
      where: { claimSubmissionId: submission!.id },
    });
    expect(count).toBe(0);
  });

  it('blocks assembly when case not Approved', async () => {
    if (!ready) return;
    const pendingCase = await prisma.case.create({
      data: {
        tenantId,
        caseRef: `CASE-PEND-${suffix}`,
        payerId: (await prisma.payer.findFirstOrThrow()).id,
        visitId: (await prisma.visit.findFirstOrThrow({ where: { tenantId } })).id,
        status: CaseStatus.Pending,
      },
    });
    await expect(
      assembly.assembleClaimSubmission(pendingCase.id, 'tester', tenantId),
    ).rejects.toMatchObject({ blockers: expect.any(Array) });
    await prisma.case.delete({ where: { id: pendingCase.id } });
  });
});
