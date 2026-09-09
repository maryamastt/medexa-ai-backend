import { execSync } from 'child_process';
import { randomUUID } from 'crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { CaseStatus, Prisma, PrismaClient } from '@prisma/client';
import { Pool, Client } from 'pg';
import { ConsultationNoteStatus } from '../ambient-listening/ambient-listening.enums';
import {
  CaseBillingStatus,
  CaseWorkflowStep,
  LegalNoteSection,
} from './consultation-note.constants';
import { ConsultationNoteSectionCryptoService } from './services/consultation-note-section-crypto.service';
import { ConsultationNoteCompletenessService } from './services/consultation-note-completeness.service';
import { ConsultationNoteContentHashService } from './services/consultation-note-content-hash.service';
import { ConsultationNoteSignatureReadinessService } from './services/consultation-note-signature-readiness.service';
import { ConsultationNoteSigningService } from './services/consultation-note-signing.service';
import { SigningClinicianLicenceService } from './services/signing-clinician-licence.service';
import { TimeBasedCptService } from '../service-orders/services/time-based-cpt.service';
import type { PrismaService } from '../../infrastructure/prisma/prisma.service';
import type { AuthenticatedAccount } from '../accounts/accounts.service';

export const wp171PostgresAssertionReport = {
  run: [] as string[],
  pass: [] as string[],
  fail: [] as string[],
  skipped: [] as string[],
};

const requested = process.env.RUN_WP171_POSTGRES === 'true';
const baseDatabaseUrl = process.env.DATABASE_URL;
const safeLocalDatabase =
  requested
  && Boolean(baseDatabaseUrl)
  && process.env.RUN_DB_TESTS !== '0'
  && (() => {
    try {
      const host = new URL(baseDatabaseUrl!).hostname;
      return ['localhost', '127.0.0.1', '::1'].includes(host);
    } catch {
      return false;
    }
  })();

const describePostgres = safeLocalDatabase ? describe : describe.skip;

function wp171TestDatabaseUrl(): string | null {
  if (!baseDatabaseUrl) return null;
  const url = new URL(baseDatabaseUrl);
  url.pathname = '/medexa_wp171_test';
  return url.toString();
}

async function ensureWp171TestDatabase(): Promise<string | null> {
  const testUrl = wp171TestDatabaseUrl();
  if (!testUrl || !baseDatabaseUrl) return null;
  const admin = new URL(baseDatabaseUrl);
  admin.pathname = '/postgres';
  const client = new Client({ connectionString: admin.toString() });
  try {
    await client.connect();
    const exists = await client.query(
      'SELECT 1 FROM pg_database WHERE datname = $1',
      ['medexa_wp171_test'],
    );
    if (exists.rowCount === 0) {
      await client.query('CREATE DATABASE medexa_wp171_test');
    }
    return testUrl;
  } catch (error) {
    console.warn('[wp171] unable to create isolated test database', error);
    return null;
  } finally {
    await client.end().catch(() => undefined);
  }
}

function deployMigrations(databaseUrl: string): void {
  execSync('npx prisma migrate deploy', {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: 'pipe',
  });
}

function track(name: string, fn: () => Promise<void>) {
  return async () => {
    wp171PostgresAssertionReport.run.push(name);
    try {
      await fn();
      wp171PostgresAssertionReport.pass.push(name);
    } catch (error) {
      wp171PostgresAssertionReport.fail.push(name);
      throw error;
    }
  };
}

let tenantIdGetter: () => string = () => '';
function tenantIdRef(): string {
  return tenantIdGetter();
}

function createTenantScopedPrisma(client: PrismaClient): PrismaService {
  const scoped = new Proxy(client, {
    get(target, prop, receiver) {
      if (prop === '$transaction') {
        return (
          fn: (tx: Prisma.TransactionClient) => Promise<unknown>,
          options?: Parameters<PrismaClient['$transaction']>[1],
        ) =>
          target.$transaction(async (tx) => {
            const currentTenantId = tenantIdRef();
            if (currentTenantId) {
              await tx.$executeRaw`SELECT set_config('app.tenant_id', ${currentTenantId}, true)`;
            }
            return fn(tx);
          }, {
            maxWait: 10_000,
            timeout: 30_000,
            ...(typeof options === 'object' && options ? options : {}),
          });
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return scoped as unknown as PrismaService;
}

describePostgres('WP-171 consultation note signing (PostgreSQL)', () => {
  jest.setTimeout(180_000);

  let ready = false;
  let databaseUrl = '';
  let prisma!: PrismaClient;
  let pool!: Pool;
  let signing!: ConsultationNoteSigningService;
  let crypto!: ConsultationNoteSectionCryptoService;
  let tenantId = '';
  let actor!: AuthenticatedAccount;
  let noteId = '';
  let sectionId = '';
  let orderId = '';
  let payerId = '';
  let coverageId = '';
  let visitId = '';
  let patientId = '';
  let encounterId = '';
  let clinicianId = '';

  beforeAll(async () => {
    if (!safeLocalDatabase) {
      wp171PostgresAssertionReport.skipped.push('suite: RUN_WP171_POSTGRES not enabled for local DB');
      return;
    }
    databaseUrl = (await ensureWp171TestDatabase()) ?? '';
    if (!databaseUrl) {
      wp171PostgresAssertionReport.skipped.push('suite: isolated medexa_wp171_test database unavailable');
      return;
    }
    try {
      deployMigrations(databaseUrl);
      pool = new Pool({ connectionString: databaseUrl });
      prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
      await prisma.$connect();
      crypto = new ConsultationNoteSectionCryptoService();
      const scopedPrisma = createTenantScopedPrisma(prisma);
      const clinicianLicence = new SigningClinicianLicenceService(scopedPrisma);
      signing = new ConsultationNoteSigningService(
        scopedPrisma,
        new ConsultationNoteContentHashService(),
        new ConsultationNoteSignatureReadinessService(
          crypto,
          new ConsultationNoteCompletenessService(),
          new TimeBasedCptService(),
          clinicianLicence,
        ),
        clinicianLicence,
      );
      ready = true;
    } catch (error) {
      wp171PostgresAssertionReport.skipped.push(`suite: migration/bootstrap failed (${String(error)})`);
      ready = false;
    }
  });

  beforeEach(async () => {
    if (!ready) return;
    const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const tenant = await prisma.tenant.create({
      data: { name: `wp171-${suffix}`, slug: `wp171-${suffix}`, facilityLicense: 'DHA-F-WP171' },
    });
    tenantId = tenant.id;
    tenantIdGetter = () => tenantId;
    await prisma.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, false)`;
    const user = await prisma.appUser.create({
      data: {
        tenantId,
        cognitoSub: `wp171-${suffix}`,
        email: `wp171-${suffix}@example.test`,
        displayName: 'WP171 Clinician',
        dhaLicenceId: 'DHA-P-1234567',
      },
    });
    clinicianId = user.id;
    actor = {
      id: clinicianId,
      email: user.email,
      firstName: 'WP171',
      lastName: 'Clinician',
      tenant: { id: tenantId, name: tenant.name, slug: tenant.slug },
      role: { name: 'CLINICIAN' },
      permissions: ['clinical:sign'],
    };
    const patient = await prisma.patient.create({
      data: {
        tenantId,
        mrn: `MRN-${suffix}`,
        emiratesId: '784-1990-4444444-4',
        fullName: 'WP171 Patient',
        emiratesIdEnc: Buffer.from('784-1990-4444444-4'),
        emiratesIdHash: `eid-${suffix}`,
        fullNameEnc: Buffer.from('WP171 Patient'),
      },
    });
    patientId = patient.id;
    const payer = await prisma.payer.create({
      data: { payerCode: `P-${suffix}`, name: 'WP171 Payer' },
    });
    payerId = payer.id;
    const coverage = await prisma.coverage.create({
      data: {
        tenantId,
        patientId,
        payerId,
        memberIdEnc: Buffer.from('member'),
        memberIdHash: `member-${suffix}`,
        status: 'ACTIVE',
      },
    });
    coverageId = coverage.id;
    const visit = await prisma.visit.create({
      data: {
        tenantId,
        patientId,
        facilityId: 'DHA-F-WP171',
        department: 'OPD',
        visitType: 'OUTPATIENT',
        checkedInAt: new Date(),
        checkedInById: clinicianId,
        coverageId,
      },
    });
    visitId = visit.id;
    const encounter = await prisma.encounter.create({
      data: {
        tenantId,
        patientId,
        visitId,
        coverageId,
        facilityId: 'DHA-F-WP171',
        clinicianId: 'DHA-P-1234567',
        startAt: new Date(),
      },
    });
    encounterId = encounter.id;
    const note = await prisma.consultationNote.create({
      data: {
        tenantId,
        visitId,
        encounterId,
        noteKind: 'CONSULTATION',
        status: 'DRAFT',
      },
    });
    noteId = note.id;
    for (const section of Object.values(LegalNoteSection)) {
      await prisma.noteSection.create({
        data: {
          tenantId,
          noteId,
          section,
          bodyEnc: crypto.encryptNarrativeForStorage(`${section} narrative`),
          authoredById: clinicianId,
        },
      });
    }
    const section = await prisma.noteSection.findFirst({ where: { noteId, section: LegalNoteSection.HPI } });
    sectionId = section!.id;
    await prisma.dictCpt.upsert({
      where: { code: '99213' },
      create: {
        code: '99213',
        description: 'Office visit',
        active: true,
        isTimeBased: true,
        timeMinimumMinutes: 15,
        timeUnitMinutes: 15,
      },
      update: {
        isTimeBased: true,
        timeMinimumMinutes: 15,
        timeUnitMinutes: 15,
      },
    });
    const order = await prisma.serviceOrder.create({
      data: {
        tenantId,
        visitId,
        encounterId,
        noteId,
        code: '99213',
        description: 'Visit',
        orderedById: clinicianId,
        orderedAt: new Date(),
        startedAt: new Date('2026-09-01T10:00:00.000Z'),
        endedAt: new Date('2026-09-01T10:30:00.000Z'),
        performedAt: new Date('2026-09-01T10:30:00.000Z'),
        units: 2,
      },
    });
    orderId = order.id;
  });

  afterAll(async () => {
    if (prisma) await prisma.$disconnect().catch(() => undefined);
    if (pool) await pool.end().catch(() => undefined);
  });

  it('signed ConsultationNote UPDATE rejected', async () => {
    if (!ready) {
      wp171PostgresAssertionReport.skipped.push('signed ConsultationNote UPDATE rejected');
      return;
    }
    await track('signed ConsultationNote UPDATE rejected', async () => {
      const signed = await signing.signConsultationNote(tenantId, noteId, actor);
      expect(signed.status).toBe(ConsultationNoteStatus.SIGNED);
      await expect(
        prisma.consultationNote.update({ where: { id: noteId }, data: { status: 'DRAFT' } }),
      ).rejects.toThrow(/immutable/i);
    })();
  });

  it('signed parent NoteSection UPDATE rejected', async () => {
    if (!ready) {
      wp171PostgresAssertionReport.skipped.push('signed parent NoteSection UPDATE rejected');
      return;
    }
    await track('signed parent NoteSection UPDATE rejected', async () => {
      await signing.signConsultationNote(tenantId, noteId, actor);
      await expect(
        prisma.noteSection.update({ where: { id: sectionId }, data: { section: LegalNoteSection.MDM } }),
      ).rejects.toThrow(/immutable/i);
    })();
  });

  it('signed parent NoteSection DELETE rejected', async () => {
    if (!ready) {
      wp171PostgresAssertionReport.skipped.push('signed parent NoteSection DELETE rejected');
      return;
    }
    await track('signed parent NoteSection DELETE rejected', async () => {
      await signing.signConsultationNote(tenantId, noteId, actor);
      await expect(prisma.noteSection.delete({ where: { id: sectionId } })).rejects.toThrow(/immutable/i);
    })();
  });

  it('duplicate Case for same ConsultationNote rejected', async () => {
    if (!ready) {
      wp171PostgresAssertionReport.skipped.push('duplicate Case for same ConsultationNote rejected');
      return;
    }
    await track('duplicate Case for same ConsultationNote rejected', async () => {
      await signing.signConsultationNote(tenantId, noteId, actor);
      await expect(
        prisma.case.create({
          data: {
            tenantId,
            caseRef: `DUP-${Date.now()}`,
            payerId,
            coverageId,
            visitId,
            patientId,
            encounterId,
            consultationNoteId: noteId,
            serviceSummary: 'duplicate',
            riskLevel: 'LOW',
            readinessScore: 0,
            agentDecision: 'PENDING',
            agentExplanation: 'duplicate',
            slaMinutesRemaining: 60,
          },
        }),
      ).rejects.toThrow(/uniq_case_consultation_note_id|unique/i);
    })();
  });

  it('persists canonical READY_FOR_ELIGIBILITY Case workflow state', async () => {
    if (!ready) {
      wp171PostgresAssertionReport.skipped.push('persists canonical READY_FOR_ELIGIBILITY Case workflow state');
      return;
    }
    await track('persists canonical READY_FOR_ELIGIBILITY Case workflow state', async () => {
      const signed = await signing.signConsultationNote(tenantId, noteId, actor);
      const kase = await prisma.case.findUnique({ where: { id: signed.caseId } });
      expect(kase?.workflowStep).toBe(CaseWorkflowStep.READY_FOR_ELIGIBILITY);
      expect(kase?.status).toBe(CaseStatus.Pending);
      expect(kase?.billingStatus).toBe(CaseBillingStatus.CLAIM_READY);
    })();
  });

  it('rolls back partial signed state when Case creation fails', async () => {
    if (!ready) {
      wp171PostgresAssertionReport.skipped.push('rolls back partial signed state when Case creation fails');
      return;
    }
    await track('rolls back partial signed state when Case creation fails', async () => {
      const brokenNote = await prisma.consultationNote.create({
        data: {
          tenantId,
          visitId,
          encounterId,
          noteKind: 'CONSULTATION',
          status: 'DRAFT',
        },
      });
      for (const section of Object.values(LegalNoteSection)) {
        await prisma.noteSection.create({
          data: {
            tenantId,
            noteId: brokenNote.id,
            section,
            bodyEnc: crypto.encryptNarrativeForStorage(`${section} text`),
            authoredById: clinicianId,
          },
        });
      }
      const visit = await prisma.visit.update({
        where: { id: visitId },
        data: { coverageId: null },
      });
      expect(visit.coverageId).toBeNull();
      await expect(signing.signConsultationNote(tenantId, brokenNote.id, actor)).rejects.toThrow();
      const row = await prisma.consultationNote.findUnique({ where: { id: brokenNote.id } });
      expect(row?.status).toBe('DRAFT');
      expect(row?.signedAt).toBeNull();
      await prisma.visit.update({ where: { id: visitId }, data: { coverageId } });
    })();
  });

  it('rejects legal ServiceOrder field mutation after parent note is signed', async () => {
    if (!ready) {
      wp171PostgresAssertionReport.skipped.push('rejects legal ServiceOrder field mutation after parent note is signed');
      return;
    }
    await track('rejects legal ServiceOrder field mutation after parent note is signed', async () => {
      await signing.signConsultationNote(tenantId, noteId, actor);
      await expect(
        prisma.serviceOrder.update({ where: { id: orderId }, data: { units: 99 } }),
      ).rejects.toThrow(/immutable/i);
      await expect(
        prisma.serviceOrder.update({
          where: { id: orderId },
          // Must precede fixture performedAt (2026-09-01T10:30Z) for WP-174 CHECK.
          data: {
            patientDecision: 'ProceedSelfPay',
            patientNotifiedAt: new Date('2026-09-01T09:00:00.000Z'),
          },
        }),
      ).resolves.toBeTruthy();
    })();
  });
});
