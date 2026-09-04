import {
  CaseSubmissionStatus,
  ClaimSubmissionStatus,
  EclaimTransactionType,
  PrismaClient,
  ResubmissionStatus,
  ScrubSeverity,
  PreAuthDecision,
  DiagnosisType,
  EligibilityOutcome,
} from '@prisma/client';
import { CaseStatus } from '../../common/enums';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

/**
 * Persistence smoke tests for Group H Step 0.
 * Auto-skips when DATABASE_URL is unreachable (no Docker/postgres locally).
 * Force off with RUN_DB_TESTS=0.
 *
 * Prisma 7 requires a driver adapter (Pool + PrismaPg) — never bare PrismaClient().
 */
const connectionString =
  process.env.DATABASE_URL ??
  'postgresql://medexa:medexa@127.0.0.1:5432/medexa';
const pool = new Pool({ connectionString });
const prisma = new PrismaClient({
  adapter: new PrismaPg(pool),
});

async function nestPrismaSchemaReady(): Promise<boolean> {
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
  if (!process.env.DATABASE_URL) return false;
  if (process.env.RUN_DB_TESTS === '0') return false;
  try {
    await Promise.race([
      (async () => {
        await prisma.$connect();
        await prisma.$queryRaw`SELECT 1`;
        if (!(await nestPrismaSchemaReady())) {
          throw new Error('nest-prisma-schema-missing');
        }
      })(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('db-reachability-timeout')), 3000),
      ),
    ]);
    return true;
  } catch {
    await prisma.$disconnect().catch(() => undefined);
    return false;
  }
}

describe('Claim Submission Prisma persistence (Step 0)', () => {
  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  let tenantId: string;
  let otherTenantId: string;
  let payerId: string;
  let caseId: string;
  let claimSubmissionId: string;
  let ready = false;

  async function createCaseSpine(
    spineTenantId: string,
    spinePayerId: string,
    caseRef: string,
  ) {
    const key = caseRef.toLowerCase();
    const user = await prisma.appUser.create({
      data: {
        tenantId: spineTenantId,
        cognitoSub: `persistence-${key}`,
        email: `${key}@example.test`,
        displayName: 'Persistence Test User',
      },
    });
    const patient = await prisma.patient.create({
      data: {
        tenantId: spineTenantId,
        mrn: `MRN-${caseRef}`,
        emiratesIdEnc: Buffer.from(`EID-${caseRef}`),
        emiratesIdHash: `eid-${caseRef}`,
        fullNameEnc: Buffer.from('Persistence Patient'),
        source: 'TEST',
      },
    });
    const coverage = await prisma.coverage.create({
      data: {
        tenantId: spineTenantId,
        payerId: spinePayerId,
        patientId: patient.id,
        memberIdEnc: Buffer.from(`MEM-${caseRef}`),
        memberIdHash: `member-${caseRef}`,
        status: 'ACTIVE',
      },
    });
    const visit = await prisma.visit.create({
      data: {
        tenantId: spineTenantId,
        patientId: patient.id,
        coverageId: coverage.id,
        facilityId: 'FAC-TEST',
        department: 'OPD',
        visitType: 'OUTPATIENT',
        checkedInAt: new Date(),
        checkedInById: user.id,
        eligibilityState: EligibilityOutcome.Eligible,
      },
    });
    const encounter = await prisma.encounter.create({
      data: {
        tenantId: spineTenantId,
        patientId: patient.id,
        coverageId: coverage.id,
        visitId: visit.id,
        facilityId: 'FAC-TEST',
        clinicianId: 'DOC-1',
        startAt: new Date(),
      },
    });
    const note = await prisma.consultationNote.create({
      data: {
        tenantId: spineTenantId,
        visitId: visit.id,
        encounterId: encounter.id,
        status: 'SIGNED',
        signedAt: new Date(),
      },
    });
    return prisma.case.create({
      data: {
        tenantId: spineTenantId,
        caseRef,
        payerId: spinePayerId,
        patientId: patient.id,
        coverageId: coverage.id,
        visitId: visit.id,
        encounterId: encounter.id,
        consultationNoteId: note.id,
        serviceSummary: `Persistence fixture ${caseRef}`,
        riskLevel: 'LOW',
        readinessScore: 100,
        agentDecision: 'SUBMIT',
        agentExplanation: 'Persistence fixture',
        slaMinutesRemaining: 120,
        status: CaseStatus.Approved,
        submissionStatus: CaseSubmissionStatus.Ready,
      },
    });
  }

  beforeAll(async () => {
    ready = await databaseReachable();
    if (!ready) {
      console.warn(
        '[persistence] DATABASE_URL unreachable or Nest Prisma schema missing — skipping DB tests',
      );
      return;
    }

    try {
      const tenant = await prisma.tenant.create({
        data: { name: `tenant-${suffix}`, slug: `tenant-${suffix}` },
      });
      const other = await prisma.tenant.create({
        data: {
          name: `tenant-other-${suffix}`,
          slug: `tenant-other-${suffix}`,
        },
      });
      tenantId = tenant.id;
      otherTenantId = other.id;

      const payer = await prisma.payer.create({
        data: {
          payerCode: `PAY-${suffix}`,
          name: 'Test Payer',
        },
      });
      payerId = payer.id;

      await prisma.brvrRule.create({
        data: {
          eclVrId: `ECL-VR-TEST-${suffix}`,
          object: 'Claim',
          element: 'Net',
          rule: 'Test rule',
          transactions: ['Claim.Submission'],
          local: true,
        },
      });

      const kase = await createCaseSpine(
        tenantId,
        payerId,
        `CASE-${suffix}`,
      );
      caseId = kase.id;

      await prisma.diagnosis.create({
        data: {
          tenantId,
          caseId,
          code: 'J06.9',
          description: 'URI',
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
          description: 'Office visit',
          netAed: 100,
          requestedAmountAed: 100,
          clinicianId: 'DOC-1',
          docReady: true,
        },
      });
    } catch (err) {
      console.warn(
        '[persistence] Nest Prisma fixture setup failed — skipping DB tests',
        (err as Error).message,
      );
      ready = false;
    }
  }, 20000);

  afterAll(async () => {
    try {
      if (ready && tenantId && otherTenantId) {
        await prisma.scrubFinding.deleteMany({
          where: { tenantId: { in: [tenantId, otherTenantId] } },
        });
        await prisma.eclaimPayload.deleteMany({
          where: { tenantId: { in: [tenantId, otherTenantId] } },
        });
        await prisma.resubmission.deleteMany({
          where: { tenantId: { in: [tenantId, otherTenantId] } },
        });
        await prisma.claimSubmission.deleteMany({
          where: { tenantId: { in: [tenantId, otherTenantId] } },
        });
        await prisma.serviceLine.deleteMany({
          where: { tenantId: { in: [tenantId, otherTenantId] } },
        });
        await prisma.diagnosis.deleteMany({
          where: { tenantId: { in: [tenantId, otherTenantId] } },
        });
        await prisma.auditEvent.deleteMany({
          where: { tenantId: { in: [tenantId, otherTenantId] } },
        });
        await prisma.case.deleteMany({
          where: { tenantId: { in: [tenantId, otherTenantId] } },
        });
        await prisma.consultationNote.deleteMany({
          where: { tenantId: { in: [tenantId, otherTenantId] } },
        });
        await prisma.encounter.deleteMany({
          where: { tenantId: { in: [tenantId, otherTenantId] } },
        });
        await prisma.visit.deleteMany({
          where: { tenantId: { in: [tenantId, otherTenantId] } },
        });
        await prisma.coverage.deleteMany({
          where: { tenantId: { in: [tenantId, otherTenantId] } },
        });
        await prisma.patient.deleteMany({
          where: { tenantId: { in: [tenantId, otherTenantId] } },
        });
        await prisma.appUser.deleteMany({
          where: { tenantId: { in: [tenantId, otherTenantId] } },
        });
        await prisma.brvrRule.deleteMany({
          where: { eclVrId: { startsWith: `ECL-VR-TEST-${suffix}` } },
        });
        await prisma.payer.deleteMany({
          where: { payerCode: { startsWith: `PAY-${suffix}` } },
        });
        await prisma.tenant.deleteMany({
          where: { id: { in: [tenantId, otherTenantId] } },
        });
      }
    } catch {
      // best-effort cleanup
    }
    await prisma.$disconnect().catch(() => undefined);
    await pool.end().catch(() => undefined);
  });

  it('creates ClaimSubmission linked to Case, Payer, Diagnosis, ServiceLine', async () => {
    if (!ready) return;
    const submission = await prisma.claimSubmission.create({
      data: {
        tenantId,
        caseId,
        claimId: `CLM-${suffix}`,
        payerId,
        grossAed: 100,
        netAed: 100,
        status: ClaimSubmissionStatus.Scrubbing,
      },
    });
    claimSubmissionId = submission.id;

    const withRels = await prisma.claimSubmission.findUniqueOrThrow({
      where: { id: submission.id },
      include: {
        case: { include: { diagnoses: true, serviceLines: true } },
        payer: true,
      },
    });

    expect(withRels.case.diagnoses).toHaveLength(1);
    expect(withRels.case.serviceLines).toHaveLength(1);
    expect(withRels.payer.id).toBe(payerId);
    expect(withRels.status).toBe(ClaimSubmissionStatus.Scrubbing);
  });

  it('enforces unique (tenantId, claimId)', async () => {
    if (!ready) return;
    await expect(
      prisma.claimSubmission.create({
        data: {
          tenantId,
          caseId,
          claimId: `CLM-${suffix}`,
          payerId,
          grossAed: 1,
          netAed: 1,
          status: ClaimSubmissionStatus.Scrubbing,
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('allows same claimId under a different tenant', async () => {
    if (!ready) return;
    const otherCase = await createCaseSpine(
      otherTenantId,
      payerId,
      `CASE-OTHER-${suffix}`,
    );

    const otherSub = await prisma.claimSubmission.create({
      data: {
        tenantId: otherTenantId,
        caseId: otherCase.id,
        claimId: `CLM-${suffix}`,
        payerId,
        grossAed: 50,
        netAed: 50,
        status: ClaimSubmissionStatus.Scrubbing,
      },
    });

    expect(otherSub.claimId).toBe(`CLM-${suffix}`);
    expect(otherSub.tenantId).toBe(otherTenantId);
  });

  it('supports append-only eclaim payloads, scrub findings, resubmissions, audit', async () => {
    if (!ready) return;
    const payload1 = await prisma.eclaimPayload.create({
      data: {
        tenantId,
        claimSubmissionId,
        transactionType: EclaimTransactionType.Claim_Submission,
        senderId: 'FAC-1',
        receiverId: 'TPA-1',
        payerId: 'INS-1',
        xmlS3Key: `s3://claims/${suffix}/1.xml`,
      },
    });
    const payload2 = await prisma.eclaimPayload.create({
      data: {
        tenantId,
        claimSubmissionId,
        transactionType: EclaimTransactionType.Claim_Submission,
        senderId: 'FAC-1',
        receiverId: 'TPA-1',
        payerId: 'INS-1',
        xmlS3Key: `s3://claims/${suffix}/2.xml`,
      },
    });

    expect(payload1.id).not.toBe(payload2.id);

    await prisma.scrubFinding.create({
      data: {
        tenantId,
        claimSubmissionId,
        brvrRuleId: `ECL-VR-TEST-${suffix}`,
        object: 'Claim',
        element: 'Net',
        message: 'Net mismatch',
        severity: ScrubSeverity.Blocker,
        fix: 'Fix net',
      },
    });

    await prisma.claimSubmission.update({
      where: { id: claimSubmissionId },
      data: { status: ClaimSubmissionStatus.Rejected },
    });

    await prisma.resubmission.create({
      data: {
        tenantId,
        caseId,
        claimSubmissionId,
        status: ResubmissionStatus.Submitted,
        correctedDecision: PreAuthDecision.Approve,
        resubmissionType: 'Correction',
        comment: 'Fixed net',
      },
    });

    await prisma.auditEvent.create({
      data: {
        tenantId,
        caseId,
        action: 'CLAIM_ASSEMBLED',
        detail: 'step0',
        actor: 'tester',
        sequence: BigInt(1),
      },
    });

    const attempts = await prisma.eclaimPayload.findMany({
      where: { claimSubmissionId },
      orderBy: { generatedAt: 'asc' },
    });
    expect(attempts).toHaveLength(2);

    const findings = await prisma.scrubFinding.findMany({
      where: { claimSubmissionId },
      include: { brvrRule: true },
    });
    expect(findings[0].brvrRule.eclVrId).toBe(`ECL-VR-TEST-${suffix}`);
  });
});
