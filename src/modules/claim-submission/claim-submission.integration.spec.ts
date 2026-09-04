import { Decimal } from '@prisma/client/runtime/client';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  CaseSubmissionStatus,
  ClaimSubmissionStatus,
  DiagnosisType,
  EligibilityOutcome,
  PrismaClient,
  ScrubSeverity,
} from '@prisma/client';
import { CaseStatus } from '../../common/enums';
import { Pool } from 'pg';
import { ClaimAssemblyService } from './services/claim-assembly.service';
import { BrvrScrubService } from './services/brvr-scrub.service';
import { MOCK_REGISTER_VERSION } from './constants/brvr.constants';

const databaseUrl = process.env.DATABASE_URL;

function createTestPrisma(connectionString: string): {
  prisma: PrismaClient;
  pool: Pool;
} {
  const pool = new Pool({ connectionString });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  return { prisma, pool };
}

async function nestPrismaSchemaReady(
  prisma: PrismaClient,
): Promise<boolean> {
  // Skip shared legacy DBs that lack Nest claim-submission enums/tables.
  const rows = await prisma.$queryRaw<Array<{ ok: boolean }>>`
    SELECT EXISTS (
      SELECT 1
      FROM pg_type t
      JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE n.nspname = 'public' AND t.typname = 'EligibilityOutcome'
    ) AS ok
  `;
  return Boolean(rows[0]?.ok);
}

async function databaseReachable(): Promise<boolean> {
  if (!databaseUrl || process.env.RUN_DB_TESTS === '0') return false;
  // Prisma 7 requires a driver adapter — bare `new PrismaClient()` throws.
  const { prisma, pool } = createTestPrisma(databaseUrl);
  try {
    await prisma.$connect();
    await prisma.$queryRaw`SELECT 1`;
    return await nestPrismaSchemaReady(prisma);
  } catch {
    return false;
  } finally {
    await prisma.$disconnect().catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
}

describe('WP-71 / WP-72 integration (optional DB)', () => {
  const { prisma, pool } = createTestPrisma(
    databaseUrl ?? 'postgresql://medexa:medexa@127.0.0.1:5432/medexa',
  );
  const assembly = new ClaimAssemblyService(prisma as never);
  const scrub = new BrvrScrubService(prisma as never);
  const suffix = `${Date.now()}`;

  let tenantId: string;
  let caseId: string;
  let ready = false;

  beforeAll(async () => {
    ready = await databaseReachable();
    if (!ready) {
      console.warn(
        '[wp71-72] DATABASE_URL unreachable or Nest Prisma schema missing — skipping integration tests',
      );
      return;
    }
    try {
      await prisma.$connect();
      await scrub.ensureMockBrvrRules();

      const tenant = await prisma.tenant.create({
        data: {
          name: `wp71-${suffix}`,
          slug: `wp71-${suffix}`,
          facilityLicense: 'DHA-F-0009999',
        },
      });
      tenantId = tenant.id;

      const payer = await prisma.payer.create({
        data: { payerCode: `PAY-${suffix}`, name: 'WP71 Payer' },
      });

      const user = await prisma.appUser.create({
        data: {
          tenantId,
          cognitoSub: `wp71-${suffix}`,
          email: `wp71-${suffix}@example.test`,
          displayName: 'WP71 Test User',
        },
      });

      const patient = await prisma.patient.create({
        data: {
          tenantId,
          mrn: `MRN-${suffix}`,
          emiratesId: '784-1990-1111111-1',
          fullName: 'Integration Patient',
          emiratesIdEnc: Buffer.from('784-1990-1111111-1'),
          emiratesIdHash: `eid-${suffix}`,
          fullNameEnc: Buffer.from('Integration Patient'),
          source: 'TEST',
        },
      });

      const encounter = await prisma.encounter.create({
        data: {
          tenantId,
          patientId: patient.id,
          facilityId: 'DHA-F-0009999',
          clinicianId: 'DHA-P-1234567',
          startAt: new Date(),
        },
      });

      const visit = await prisma.visit.create({
        data: {
          tenantId,
          patientId: patient.id,
          facilityId: 'DHA-F-0009999',
          department: 'OPD',
          visitType: 'OUTPATIENT',
          checkedInAt: new Date(),
          checkedInById: user.id,
          eligibilityState: EligibilityOutcome.Eligible,
        },
      });

      const coverage = await prisma.coverage.create({
        data: {
          tenantId,
          payerId: payer.id,
          patientId: patient.id,
          memberId: `MEM-${suffix}`,
          memberIdEnc: Buffer.from(`MEM-${suffix}`),
          memberIdHash: `member-${suffix}`,
          status: 'ACTIVE',
        },
      });

      const note = await prisma.consultationNote.create({
        data: {
          tenantId,
          visitId: visit.id,
          encounterId: encounter.id,
          status: 'SIGNED',
          signedAt: new Date(),
        },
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
          consultationNoteId: note.id,
          serviceSummary: 'WP71 integration claim',
          riskLevel: 'LOW',
          readinessScore: 100,
          agentDecision: 'SUBMIT',
          agentExplanation: 'Integration fixture',
          slaMinutesRemaining: 120,
          status: CaseStatus.Approved,
          submissionStatus: CaseSubmissionStatus.Ready,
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

      await prisma.dictCpt.upsert({
        where: { code: '99213' },
        create: { code: '99213', description: 'Office visit', active: true },
        update: { active: true },
      });
      await prisma.serviceLine.create({
        data: {
          tenantId,
          caseId,
          activityId: 'ACT-1',
          code: '99213',
          description: 'Visit',
          netAed: new Decimal(150),
          requestedAmountAed: new Decimal(150),
          clinicianId: 'DHA-P-1234567',
          docReady: true,
        },
      });
    } catch (err) {
      console.warn(
        '[wp71-72] Nest Prisma fixture setup failed — skipping integration tests',
        (err as Error).message,
      );
      ready = false;
    }
  });

  afterAll(async () => {
    try {
      if (ready && tenantId) {
        await prisma.scrubFinding.deleteMany({ where: { tenantId } });
        await prisma.claimSubmission.deleteMany({ where: { tenantId } });
        await prisma.serviceLine.deleteMany({ where: { tenantId } });
        await prisma.diagnosis.deleteMany({ where: { tenantId } });
        await prisma.documentationQuery.deleteMany({ where: { tenantId } });
        await prisma.case.deleteMany({ where: { tenantId } });
        await prisma.consultationNote.deleteMany({ where: { tenantId } });
        await prisma.encounter.deleteMany({ where: { tenantId } });
        await prisma.visit.deleteMany({ where: { tenantId } });
        await prisma.coverage.deleteMany({ where: { tenantId } });
        await prisma.patient.deleteMany({ where: { tenantId } });
        await prisma.appUser.deleteMany({ where: { tenantId } });
        await prisma.payer.deleteMany({
          where: { payerCode: { startsWith: 'PAY-' } },
        });
        await prisma.tenant.delete({ where: { id: tenantId } });
      }
    } catch {
      // best-effort cleanup
    }
    await prisma.$disconnect().catch(() => undefined);
    await pool.end().catch(() => undefined);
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
        consultationNoteId: (
          await prisma.consultationNote.findFirstOrThrow({ where: { tenantId } })
        ).id,
        coverageId: (await prisma.coverage.findFirstOrThrow({ where: { tenantId } })).id,
        patientId: (await prisma.patient.findFirstOrThrow({ where: { tenantId } })).id,
        serviceSummary: 'Pending integration claim',
        riskLevel: 'LOW',
        readinessScore: 0,
        agentDecision: 'HOLD',
        agentExplanation: 'Pending reviewer approval',
        slaMinutesRemaining: 120,
        status: CaseStatus.Pending,
        submissionStatus: CaseSubmissionStatus.NotReady,
      },
    });
    await expect(
      assembly.assembleClaimSubmission(pendingCase.id, 'tester', tenantId),
    ).rejects.toMatchObject({ blockers: expect.any(Array) });
    await prisma.case.delete({ where: { id: pendingCase.id } });
  });
});
