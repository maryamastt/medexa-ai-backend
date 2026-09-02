import { execSync } from 'child_process';
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient, QueryStatus } from '@prisma/client';
import { Pool, Client } from 'pg';
import { ConsultationNoteStatus } from '../ambient-listening/ambient-listening.enums';
import { LEGAL_NOTE_KIND, LegalNoteSection } from './consultation-note.constants';
import {
  ADDENDUM_NOTE_KIND,
  ADDENDUM_SECTION,
} from './documentation-query.constants';
import { ConsultationNoteSectionCryptoService } from './services/consultation-note-section-crypto.service';
import { DocumentationQueryBlockerService } from './services/documentation-query-blocker.service';
import { DocumentationQueryService } from './services/documentation-query.service';
import type { PrismaService } from '../../infrastructure/prisma/prisma.service';
import type { AuthenticatedAccount } from '../accounts/accounts.service';

export const wp175PostgresAssertionReport = {
  run: [] as string[],
  pass: [] as string[],
  fail: [] as string[],
  skipped: [] as string[],
};

const requested = process.env.RUN_WP175_POSTGRES === 'true';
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

function wp175TestDatabaseUrl(): string | null {
  if (!baseDatabaseUrl) return null;
  const url = new URL(baseDatabaseUrl);
  url.pathname = '/medexa_wp175_test';
  return url.toString();
}

async function ensureWp175TestDatabase(): Promise<string | null> {
  const testUrl = wp175TestDatabaseUrl();
  if (!testUrl || !baseDatabaseUrl) return null;
  const admin = new URL(baseDatabaseUrl);
  admin.pathname = '/postgres';
  const client = new Client({ connectionString: admin.toString() });
  try {
    await client.connect();
    const exists = await client.query(
      'SELECT 1 FROM pg_database WHERE datname = $1',
      ['medexa_wp175_test'],
    );
    if (exists.rowCount === 0) {
      await client.query('CREATE DATABASE medexa_wp175_test');
    }
    return testUrl;
  } catch (error) {
    console.warn('[wp175] unable to create isolated test database', error);
    return null;
  } finally {
    await client.end().catch(() => undefined);
  }
}

function deployMigrations(databaseUrl: string): void {
  const baselinePath = join(
    process.cwd(),
    'prisma/migrations/0_squashed_baseline/migration.sql',
  );
  const original = readFileSync(baselinePath, 'utf8');
  const patched = original
    .replace(
      'CREATE EXTENSION IF NOT EXISTS vector;',
      '-- WP-175 disposable test DB: pgvector not required for documentation-query assertions',
    )
    .replace(/"embedding" vector\(1024\)/g, '"embedding" BYTEA');
  writeFileSync(baselinePath, patched);
  try {
    execSync('npx prisma migrate deploy', {
      cwd: process.cwd(),
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: 'pipe',
    });
  } finally {
    writeFileSync(baselinePath, original);
  }
}

const suiteState = { ready: false };
let prismaRef: PrismaClient | null = null;

function track(name: string, fn: () => Promise<void>) {
  return async () => {
    if (!suiteState.ready) {
      wp175PostgresAssertionReport.skipped.push(name);
      throw new Error(`[SKIPPED] ${name}: postgres suite not ready`);
    }
    wp175PostgresAssertionReport.run.push(name);
    try {
      await applyTenantContext(tenantIdRef());
      await fn();
      wp175PostgresAssertionReport.pass.push(name);
    } catch (error) {
      wp175PostgresAssertionReport.fail.push(name);
      throw error;
    }
  };
}

let tenantIdGetter: () => string = () => '';
function tenantIdRef(): string {
  return tenantIdGetter();
}

async function applyTenantContext(tenantId: string): Promise<void> {
  if (!tenantId || !prismaRef) return;
  await prismaRef.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, false)`;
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
            const tenantId = tenantIdRef();
            if (tenantId) {
              await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
            }
            return fn(tx);
          }, options);
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return scoped as unknown as PrismaService;
}

describePostgres('WP-175 documentation query workflow (PostgreSQL)', () => {
  jest.setTimeout(180_000);

  let ready = false;
  let prisma!: PrismaClient;
  let pool!: Pool;
  let service!: DocumentationQueryService;
  let blocker!: DocumentationQueryBlockerService;
  let crypto!: ConsultationNoteSectionCryptoService;
  let tenantId = '';
  let clinicianId = '';
  let reviewerId = '';
  let noteId = '';
  let caseId = '';
  let reviewer!: AuthenticatedAccount;
  let clinician!: AuthenticatedAccount;

  beforeAll(async () => {
    if (!safeLocalDatabase) {
      wp175PostgresAssertionReport.skipped.push('suite: RUN_WP175_POSTGRES not enabled for local DB');
      return;
    }
    const databaseUrl = (await ensureWp175TestDatabase()) ?? '';
    if (!databaseUrl) {
      wp175PostgresAssertionReport.skipped.push('suite: isolated medexa_wp175_test database unavailable');
      return;
    }
    try {
      deployMigrations(databaseUrl);
      pool = new Pool({ connectionString: databaseUrl, max: 1 });
      prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
      prismaRef = prisma;
      await prisma.$connect();
      crypto = new ConsultationNoteSectionCryptoService();
      blocker = new DocumentationQueryBlockerService();
      service = new DocumentationQueryService(
        createTenantScopedPrisma(prisma),
        crypto,
        blocker,
      );
      suiteState.ready = true;
      ready = true;
    } catch (error) {
      wp175PostgresAssertionReport.skipped.push(`suite: migration/bootstrap failed (${String(error)})`);
      suiteState.ready = false;
      ready = false;
    }
  });

  beforeEach(async () => {
    if (!ready) return;
    const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const tenant = await prisma.tenant.create({
      data: { name: `wp175-${suffix}`, slug: `wp175-${suffix}`, facilityLicense: 'DHA-F-WP175' },
    });
    tenantId = tenant.id;
    tenantIdGetter = () => tenantId;
    await applyTenantContext(tenantId);
    const clinicianUser = await prisma.appUser.create({
      data: {
        tenantId,
        cognitoSub: `wp175-clin-${suffix}`,
        email: `clin-${suffix}@example.test`,
        displayName: 'WP175 Clinician',
        dhaLicenceId: 'DHA-P-1234567',
      },
    });
    clinicianId = clinicianUser.id;
    const reviewerUser = await prisma.appUser.create({
      data: {
        tenantId,
        cognitoSub: `wp175-rev-${suffix}`,
        email: `rev-${suffix}@example.test`,
        displayName: 'WP175 Reviewer',
      },
    });
    reviewerId = reviewerUser.id;
    reviewer = {
      id: reviewerId,
      email: reviewerUser.email,
      firstName: 'WP175',
      lastName: 'Reviewer',
      tenant: { id: tenantId, name: tenant.name, slug: tenant.slug },
      role: { name: 'REVIEWER' },
      permissions: ['preauth:approve'],
    };
    clinician = {
      id: clinicianId,
      email: clinicianUser.email,
      firstName: 'WP175',
      lastName: 'Clinician',
      tenant: { id: tenantId, name: tenant.name, slug: tenant.slug },
      role: { name: 'CLINICIAN' },
      permissions: ['clinical:write'],
    };
    const patient = await prisma.patient.create({
      data: {
        tenantId,
        mrn: `MRN-${suffix}`,
        emiratesId: '784-1990-5555555-5',
        fullName: 'WP175 Patient',
        emiratesIdEnc: Buffer.from('784-1990-5555555-5'),
        emiratesIdHash: `eid-${suffix}`,
        fullNameEnc: Buffer.from('WP175 Patient'),
      },
    });
    const payer = await prisma.payer.create({
      data: { payerCode: `P-${suffix}`, name: 'WP175 Payer' },
    });
    const coverage = await prisma.coverage.create({
      data: {
        tenantId,
        patientId: patient.id,
        payerId: payer.id,
        memberIdEnc: Buffer.from('member'),
        memberIdHash: `member-${suffix}`,
        status: 'ACTIVE',
      },
    });
    const visit = await prisma.visit.create({
      data: {
        tenantId,
        patientId: patient.id,
        facilityId: 'DHA-F-WP175',
        department: 'OPD',
        visitType: 'OUTPATIENT',
        checkedInAt: new Date(),
        checkedInById: clinicianId,
        coverageId: coverage.id,
      },
    });
    const encounter = await prisma.encounter.create({
      data: {
        tenantId,
        patientId: patient.id,
        visitId: visit.id,
        coverageId: coverage.id,
        facilityId: 'DHA-F-WP175',
        clinicianId,
        startAt: new Date(),
      },
    });
    const note = await prisma.consultationNote.create({
      data: {
        tenantId,
        visitId: visit.id,
        encounterId: encounter.id,
        noteKind: LEGAL_NOTE_KIND,
        status: ConsultationNoteStatus.DRAFT,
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
    const createdCase = await prisma.case.create({
      data: {
        tenantId,
        caseRef: `CASE-${suffix}`,
        payerId: payer.id,
        coverageId: coverage.id,
        visitId: visit.id,
        patientId: patient.id,
        encounterId: encounter.id,
        consultationNoteId: noteId,
        serviceSummary: 'WP175 test case',
        riskLevel: 'Low',
        readinessScore: 80,
        agentDecision: 'Approve',
        agentExplanation: 'WP175 fixture',
        slaMinutesRemaining: 60,
        status: 'Pending',
      },
    });
    caseId = createdCase.id;
    await prisma.consultationNote.update({
      where: { id: noteId },
      data: {
        caseId,
        status: ConsultationNoteStatus.SIGNED,
        signedAt: new Date(),
        signedById: clinicianId,
        signerLicenceId: 'DHA-P-1234567',
        contentHash: Buffer.from('cafebabe', 'hex'),
      },
    });
  });

  afterAll(async () => {
    if (prisma) await prisma.$disconnect().catch(() => undefined);
    if (pool) await pool.end().catch(() => undefined);
  });

  it(
    'rejects ANSWERED without responseNoteId at database layer',
    track('answered-without-response-note-id', async () => {
      await expect(
        prisma.documentationQuery.create({
          data: {
            tenantId,
            caseId,
            noteId,
            reason: 'MissingMDM',
            question: 'MDM?',
            status: QueryStatus.Answered,
            raisedById: reviewerId,
            raisedAt: new Date(),
            respondedAt: new Date(),
          },
        }),
      ).rejects.toThrow();
    }),
  );

  it(
    'rejects ANSWERED without respondedAt at database layer',
    track('answered-without-responded-at', async () => {
      const addendum = await prisma.consultationNote.create({
        data: {
          tenantId,
          visitId: (await prisma.consultationNote.findFirst({ where: { id: noteId } }))!.visitId,
          encounterId: (await prisma.consultationNote.findFirst({ where: { id: noteId } }))!.encounterId,
          noteKind: ADDENDUM_NOTE_KIND,
          parentNoteId: noteId,
          status: 'SUBMITTED',
        },
      });
      await expect(
        prisma.documentationQuery.create({
          data: {
            tenantId,
            caseId,
            noteId,
            reason: 'MissingMDM',
            question: 'MDM?',
            status: QueryStatus.Answered,
            raisedById: reviewerId,
            raisedAt: new Date(),
            responseNoteId: addendum.id,
          },
        }),
      ).rejects.toThrow();
    }),
  );

  it(
    'rejects CLOSED without closedAt at database layer',
    track('closed-without-closed-at', async () => {
      await expect(
        prisma.documentationQuery.create({
          data: {
            tenantId,
            caseId,
            noteId,
            reason: 'Other',
            question: 'Why?',
            status: QueryStatus.Closed,
            raisedById: reviewerId,
            raisedAt: new Date(),
          },
        }),
      ).rejects.toThrow();
    }),
  );

  it(
    'original signed note unchanged after query raised',
    track('parent-note-unchanged-after-raise', async () => {
      const before = await prisma.consultationNote.findFirst({ where: { id: noteId } });
      await service.raiseQuery(tenantId, noteId, reviewer, {
        reason: 'MissingMDM',
        question: 'Clarify MDM',
      });
      const after = await prisma.consultationNote.findFirst({ where: { id: noteId } });
      expect(Buffer.from(after!.contentHash ?? [])).toEqual(Buffer.from(before!.contentHash ?? []));
      expect(after!.status).toBe(ConsultationNoteStatus.SIGNED);
    }),
  );

  it(
    'addendum is separate ConsultationNote linked to parent',
    track('addendum-separate-note', async () => {
      await service.raiseQuery(tenantId, noteId, reviewer, {
        reason: 'MissingTimeSpan',
        question: 'Time?',
      });
      const query = await prisma.documentationQuery.findFirst({ where: { noteId } });
      await service.respondToQuery(tenantId, query!.id, clinician, {
        clarification: '32 minutes documented.',
      });
      const addendum = await prisma.consultationNote.findFirst({
        where: { parentNoteId: noteId, noteKind: ADDENDUM_NOTE_KIND },
      });
      expect(addendum).toBeTruthy();
      expect(addendum!.id).not.toBe(noteId);
      expect(addendum!.parentNoteId).toBe(noteId);
      const section = await prisma.noteSection.findFirst({
        where: { noteId: addendum!.id, section: ADDENDUM_SECTION },
      });
      expect(section).toBeTruthy();
    }),
  );

  it(
    'blocker identifies OPEN and ANSWERED; CLOSED does not block',
    track('blocker-open-answered-closed', async () => {
      const raised = await service.raiseQuery(tenantId, noteId, reviewer, {
        reason: 'DiagnosisMismatch',
        question: 'Dx?',
      });
      expect(
        blocker.assertNoOpenDocumentationQueries([
          { id: raised.id, reason: raised.reason, status: QueryStatus.Open },
        ]),
      ).toHaveLength(1);

      const answered = await service.respondToQuery(tenantId, raised.id, clinician, {
        clarification: 'Dx clarified.',
      });
      expect(
        blocker.assertNoOpenDocumentationQueries([
          { id: answered.id, reason: answered.reason, status: QueryStatus.Answered },
        ]),
      ).toHaveLength(1);

      const closed = await service.closeQuery(tenantId, raised.id, reviewer);
      expect(
        blocker.assertNoOpenDocumentationQueries([
          { id: closed.id, reason: closed.reason, status: QueryStatus.Closed },
        ]),
      ).toHaveLength(0);
    }),
  );

  it(
    'original signed note contentHash unchanged after addendum response',
    track('parent-content-hash-unchanged-after-respond', async () => {
      const before = await prisma.consultationNote.findFirst({ where: { id: noteId } });
      await service.raiseQuery(tenantId, noteId, reviewer, {
        reason: 'MissingMDM',
        question: 'Clarify',
      });
      const query = await prisma.documentationQuery.findFirst({ where: { noteId } });
      await service.respondToQuery(tenantId, query!.id, clinician, {
        clarification: 'Clarification narrative.',
      });
      const after = await prisma.consultationNote.findFirst({ where: { id: noteId } });
      expect(Buffer.from(after!.contentHash ?? [])).toEqual(Buffer.from(before!.contentHash ?? []));
    }),
  );

  it(
    'rejects UPDATE on submitted addendum section at database layer',
    track('submitted-addendum-section-immutable', async () => {
      await service.raiseQuery(tenantId, noteId, reviewer, {
        reason: 'Other',
        question: 'Why?',
      });
      const query = await prisma.documentationQuery.findFirst({ where: { noteId } });
      await service.respondToQuery(tenantId, query!.id, clinician, {
        clarification: 'Initial clarification.',
      });
      const answered = await prisma.documentationQuery.findFirst({ where: { noteId } });
      const section = await prisma.noteSection.findFirst({
        where: { noteId: answered!.responseNoteId!, section: ADDENDUM_SECTION },
      });
      await expect(
        prisma.noteSection.update({
          where: { id: section!.id },
          data: {
            bodyEnc: crypto.encryptNarrativeForStorage('mutated'),
          },
        }),
      ).rejects.toThrow(/immutable/i);
    }),
  );
});

afterAll(() => {
  const { run, pass, fail, skipped } = wp175PostgresAssertionReport;
  // eslint-disable-next-line no-console
  console.log(
    `[wp175-postgres] RUN=${run.length} PASS=${pass.length} FAIL=${fail.length} SKIPPED=${skipped.length}`,
  );
});
