import { execSync } from 'child_process';
import { readFileSync, writeFileSync } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient, QueryStatus } from '@prisma/client';
import { Pool, Client } from 'pg';
import { ConsultationNoteStatus } from '../ambient-listening/ambient-listening.enums';
import {
  CaseWorkflowStep,
  LEGAL_NOTE_KIND,
  LegalNoteSection,
} from '../clinical-documentation/consultation-note.constants';
import { ConsultationNoteSectionCryptoService } from '../clinical-documentation/services/consultation-note-section-crypto.service';
import { DocumentationQueryBlockerService } from '../clinical-documentation/services/documentation-query-blocker.service';
import { ensurePendingHandoffInTransaction } from './rcm-pipeline-handoff.persistence';
import { wp31IdempotencyKey, RcmPipelineHandoffStatus } from './rcm-pipeline.constants';
import { RcmPipelineHandoffService } from './rcm-pipeline-handoff.service';
import { RcmPipelineDispatchService } from './services/rcm-pipeline-dispatch.service';
import type { PrismaService } from '../../infrastructure/prisma/prisma.service';

export const wp31PostgresAssertionReport = {
  run: [] as string[],
  pass: [] as string[],
  fail: [] as string[],
  skipped: [] as string[],
};

const requested = process.env.RUN_WP31_POSTGRES === 'true';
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

function wp31TestDatabaseUrl(): string | null {
  if (!baseDatabaseUrl) return null;
  const url = new URL(baseDatabaseUrl);
  url.pathname = '/medexa_wp31_test';
  return url.toString();
}

async function ensureWp31TestDatabase(): Promise<string | null> {
  const testUrl = wp31TestDatabaseUrl();
  if (!testUrl || !baseDatabaseUrl) return null;
  const admin = new URL(baseDatabaseUrl);
  admin.pathname = '/postgres';
  const client = new Client({ connectionString: admin.toString() });
  try {
    await client.connect();
    const exists = await client.query(
      'SELECT 1 FROM pg_database WHERE datname = $1',
      ['medexa_wp31_test'],
    );
    if (exists.rowCount === 0) {
      await client.query('CREATE DATABASE medexa_wp31_test');
    }
    return testUrl;
  } catch (error) {
    console.warn('[wp31] unable to create isolated test database', error);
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
      '-- WP-31 disposable test DB: pgvector not required',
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

function track(name: string, fn: () => Promise<void>) {
  return async () => {
    if (!suiteState.ready) {
      wp31PostgresAssertionReport.skipped.push(name);
      throw new Error(`[SKIPPED] ${name}: postgres suite not ready`);
    }
    wp31PostgresAssertionReport.run.push(name);
    try {
      await applyTenantContext(tenantIdRef());
      await fn();
      wp31PostgresAssertionReport.pass.push(name);
    } catch (error) {
      wp31PostgresAssertionReport.fail.push(name);
      throw error;
    }
  };
}

describePostgres('WP-31 RCM pipeline handoff (PostgreSQL)', () => {
  jest.setTimeout(180_000);

  let ready = false;
  let prisma!: PrismaClient;
  let pool!: Pool;
  let service!: RcmPipelineHandoffService;
  let crypto!: ConsultationNoteSectionCryptoService;
  let tenantId = '';
  let caseId = '';
  let noteId = '';
  let clinicianId = '';

  beforeAll(async () => {
    if (!safeLocalDatabase) {
      wp31PostgresAssertionReport.skipped.push('suite: RUN_WP31_POSTGRES not enabled for local DB');
      return;
    }
    const databaseUrl = (await ensureWp31TestDatabase()) ?? '';
    if (!databaseUrl) {
      wp31PostgresAssertionReport.skipped.push('suite: isolated medexa_wp31_test database unavailable');
      return;
    }
    try {
      deployMigrations(databaseUrl);
      pool = new Pool({ connectionString: databaseUrl, max: 1 });
      prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
      prismaRef = prisma;
      await prisma.$connect();
      crypto = new ConsultationNoteSectionCryptoService();
      const dispatch = new RcmPipelineDispatchService({
        putEvent: async () => ({ stub: true, detailType: 'case.ready_for_rcm' }),
      } as never);
      service = new RcmPipelineHandoffService(
        createTenantScopedPrisma(prisma),
        new DocumentationQueryBlockerService(),
        dispatch,
      );
      suiteState.ready = true;
      ready = true;
    } catch (error) {
      wp31PostgresAssertionReport.skipped.push(`suite: migration/bootstrap failed (${String(error)})`);
      suiteState.ready = false;
      ready = false;
    }
  });

  beforeEach(async () => {
    if (!ready) return;
    const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
    const tenant = await prisma.tenant.create({
      data: { name: `wp31-${suffix}`, slug: `wp31-${suffix}`, facilityLicense: 'DHA-F-WP31' },
    });
    tenantId = tenant.id;
    tenantIdGetter = () => tenantId;
    await applyTenantContext(tenantId);
    const clinicianUser = await prisma.appUser.create({
      data: {
        tenantId,
        cognitoSub: `wp31-clin-${suffix}`,
        email: `clin-${suffix}@example.test`,
        displayName: 'WP31 Clinician',
        dhaLicenceId: 'DHA-P-1234567',
      },
    });
    clinicianId = clinicianUser.id;
    const patient = await prisma.patient.create({
      data: {
        tenantId,
        mrn: `MRN-${suffix}`,
        emiratesId: '784-1990-5555555-5',
        fullName: 'WP31 Patient',
        emiratesIdEnc: Buffer.from('784-1990-5555555-5'),
        emiratesIdHash: `eid-${suffix}`,
        fullNameEnc: Buffer.from('WP31 Patient'),
      },
    });
    const payer = await prisma.payer.create({
      data: { payerCode: `P-${suffix}`, name: 'WP31 Payer' },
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
        facilityId: 'DHA-F-WP31',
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
        facilityId: 'DHA-F-WP31',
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
        serviceSummary: 'WP31 test case',
        riskLevel: 'Low',
        readinessScore: 80,
        agentDecision: 'Approve',
        agentExplanation: 'WP31 fixture',
        slaMinutesRemaining: 60,
        status: 'Pending',
        workflowStep: CaseWorkflowStep.READY_FOR_ELIGIBILITY,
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
    await prisma.$transaction(async (tx) => {
      await ensurePendingHandoffInTransaction(tx, {
        tenantId,
        caseId,
        consultationNoteId: noteId,
        actorId: clinicianId,
      });
    });
  });

  afterAll(async () => {
    if (prisma) await prisma.$disconnect().catch(() => undefined);
    if (pool) await pool.end().catch(() => undefined);
  });

  it(
    'persists unique idempotency key per Case',
    track('unique-idempotency-key', async () => {
      const first = await service.dispatchAfterSign({
        tenantId,
        caseId,
        consultationNoteId: noteId,
        actorId: clinicianId,
      });
      const second = await service.dispatchAfterSign({
        tenantId,
        caseId,
        consultationNoteId: noteId,
        actorId: clinicianId,
      });
      expect(first.idempotencyKey).toBe(wp31IdempotencyKey(tenantId, caseId));
      expect(second.id).toBe(first.id);
      const rows = await prisma.rcmPipelineHandoff.findMany({ where: { caseId } });
      expect(rows).toHaveLength(1);
    }),
  );

  it(
    'signed note contentHash unchanged after handoff',
    track('signed-note-unchanged', async () => {
      const before = await prisma.consultationNote.findFirst({ where: { id: noteId } });
      await service.dispatchAfterSign({
        tenantId,
        caseId,
        consultationNoteId: noteId,
        actorId: clinicianId,
      });
      const after = await prisma.consultationNote.findFirst({ where: { id: noteId } });
      expect(Buffer.from(after!.contentHash ?? [])).toEqual(Buffer.from(before!.contentHash ?? []));
    }),
  );

  it(
    'records DISPATCH_FAILED when EventBridge is stubbed and remains retryable',
    track('failed-dispatch-retryable', async () => {
      const failed = await service.attemptHandoff({
        tenantId,
        caseId,
        consultationNoteId: noteId,
        actorId: clinicianId,
      });
      expect(failed.status).toBe(RcmPipelineHandoffStatus.DISPATCH_FAILED);
      const persisted = await prisma.rcmPipelineHandoff.findFirst({ where: { caseId } });
      expect(persisted?.lastError).toBe('event_bus_unconfigured');
      expect(persisted?.attempts).toBeGreaterThanOrEqual(1);
    }),
  );

  it(
    'blocks handoff when documentation query is OPEN',
    track('blocked-open-documentation-query', async () => {
      await prisma.documentationQuery.create({
        data: {
          tenantId,
          caseId,
          noteId,
          reason: 'MissingMDM',
          question: 'Clarify?',
          status: QueryStatus.Open,
          raisedById: clinicianId,
          raisedAt: new Date(),
        },
      });
      const result = await service.attemptHandoff({
        tenantId,
        caseId,
        consultationNoteId: noteId,
        actorId: clinicianId,
      });
      expect(result.status).toBe(RcmPipelineHandoffStatus.BLOCKED_DOCUMENTATION);
    }),
  );
});

afterAll(() => {
  const { run, pass, fail, skipped } = wp31PostgresAssertionReport;
  // eslint-disable-next-line no-console
  console.log(
    `[wp31-postgres] RUN=${run.length} PASS=${pass.length} FAIL=${fail.length} SKIPPED=${skipped.length}`,
  );
});
