import { randomUUID } from 'crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import { Pool } from 'pg';
import { ConsultationNoteService } from './consultation-note.service';
import {
  LEGAL_NOTE_KIND,
  LegalNoteSection,
} from './consultation-note.constants';
import { ConsultationNoteCompletenessService } from './services/consultation-note-completeness.service';
import { ConsultationNoteDraftMapperService } from './services/consultation-note-draft-mapper.service';
import { ConsultationNoteSectionCryptoService } from './services/consultation-note-section-crypto.service';
import type { AuthenticatedAccount } from '../accounts/accounts.service';

const databaseUrl =
  process.env.TEST_DATABASE_URL ??
  process.env.DATABASE_URL;
const requested = process.env.RUN_WP170_POSTGRES === 'true';
const safeLocalDatabase =
  requested
  && Boolean(databaseUrl)
  && process.env.RUN_DB_TESTS !== '0'
  && (() => {
    try {
      const host = new URL(databaseUrl!).hostname;
      return ['localhost', '127.0.0.1', '::1'].includes(host);
    } catch {
      return false;
    }
  })();

const describePostgres = safeLocalDatabase ? describe : describe.skip;

function createTestPrisma(connectionString: string): { prisma: PrismaClient; pool: Pool } {
  const pool = new Pool({ connectionString });
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  return { prisma, pool };
}

async function wp170SchemaReady(prisma: PrismaClient): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ ok: boolean }>>`
    SELECT EXISTS (
      SELECT 1
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'consultation_note'
        AND column_name = 'note_kind'
    )
    AND EXISTS (
      SELECT 1
      FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name = 'note_section'
    )
    AND EXISTS (
      SELECT 1
      FROM pg_type t
      JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE n.nspname = 'public' AND t.typname = 'EligibilityOutcome'
    ) AS ok
  `;
  return Boolean(rows[0]?.ok);
}

async function databaseReachable(): Promise<boolean> {
  if (!databaseUrl || process.env.RUN_DB_TESTS === '0' || !requested) return false;
  const { prisma, pool } = createTestPrisma(databaseUrl);
  try {
    await prisma.$connect();
    await prisma.$queryRaw`SELECT 1`;
    return await wp170SchemaReady(prisma);
  } catch {
    return false;
  } finally {
    await prisma.$disconnect().catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
}

describePostgres('WP-170 consultation note (PostgreSQL)', () => {
  jest.setTimeout(90_000);

  const suffix = `${Date.now()}-${randomUUID().slice(0, 8)}`;
  let prisma!: PrismaClient;
  let pool!: Pool;
  const crypto = new ConsultationNoteSectionCryptoService();
  let service!: ConsultationNoteService;

  let ready = false;
  let tenantId = '';
  let clinicianId = '';
  let encounterId = '';
  let noteId = '';
  let actor!: AuthenticatedAccount;

  function fixture() {
    if (!ready || !tenantId || !noteId || !encounterId) {
      return null;
    }
    return { tenantId, noteId, encounterId, clinicianId, actor };
  }

  beforeAll(async () => {
    ready = await databaseReachable();
    if (!ready) {
      console.warn(
        '[wp170] DATABASE_URL unreachable, RUN_WP170_POSTGRES not set, Nest Prisma schema incomplete — skipping Postgres tests',
      );
      return;
    }

    ({ prisma, pool } = createTestPrisma(databaseUrl!));
    service = new ConsultationNoteService(
      prisma as never,
      crypto,
      new ConsultationNoteCompletenessService(),
      new ConsultationNoteDraftMapperService(),
    );

    try {
      await prisma.$connect();

      const tenant = await prisma.tenant.create({
        data: {
          name: `wp170-${suffix}`,
          slug: `wp170-${suffix}`,
          facilityLicense: 'DHA-F-WP170',
        },
      });
      tenantId = tenant.id;

      const user = await prisma.appUser.create({
        data: {
          tenantId,
          cognitoSub: `wp170-${suffix}`,
          email: `wp170-${suffix}@example.test`,
          displayName: 'WP170 Clinician',
        },
      });
      clinicianId = user.id;

      actor = {
        id: clinicianId,
        email: user.email,
        firstName: 'WP170',
        lastName: 'Clinician',
        tenant: { id: tenantId, name: tenant.name, slug: tenant.slug },
        role: { name: 'CLINICIAN' },
        permissions: ['*'],
      };

      const patient = await prisma.patient.create({
        data: {
          tenantId,
          mrn: `MRN-WP170-${suffix}`,
          emiratesId: '784-1990-2222222-2',
          fullName: 'WP170 Patient',
          emiratesIdEnc: Buffer.from('784-1990-2222222-2'),
          emiratesIdHash: `eid-wp170-${suffix}`,
          fullNameEnc: Buffer.from('WP170 Patient'),
        },
      });

      const visit = await prisma.visit.create({
        data: {
          tenantId,
          patientId: patient.id,
          facilityId: 'DHA-F-WP170',
          department: 'OPD',
          visitType: 'OUTPATIENT',
          checkedInAt: new Date(),
          checkedInById: clinicianId,
        },
      });

      const encounter = await prisma.encounter.create({
        data: {
          tenantId,
          patientId: patient.id,
          visitId: visit.id,
          startAt: new Date(),
          createdBy: `wp170-${suffix}`,
        },
      });
      encounterId = encounter.id;

      const created = await service.createForEncounter(tenantId, encounterId, actor, {});
      noteId = created.id;
    } catch (error) {
      ready = false;
      console.warn('[wp170] fixture setup failed — skipping Postgres tests', error);
    }
  });

  afterAll(async () => {
    if (!ready || !tenantId) {
      await pool?.end().catch(() => undefined);
      return;
    }
    try {
      await prisma.noteSection.deleteMany({ where: { tenantId } });
      await prisma.consultationNote.deleteMany({ where: { tenantId } });
      await prisma.encounter.deleteMany({ where: { tenantId } });
      await prisma.visit.deleteMany({ where: { tenantId } });
      await prisma.patient.deleteMany({ where: { tenantId } });
      await prisma.appUser.deleteMany({ where: { tenantId } });
      await prisma.tenant.delete({ where: { id: tenantId } });
    } finally {
      await prisma.$disconnect().catch(() => undefined);
      await pool.end().catch(() => undefined);
    }
  });

  it('persists legal ConsultationNote as DRAFT with null signature/case fields', async () => {
    const ctx = fixture();
    if (!ctx) return;
    const row = await prisma.consultationNote.findUnique({ where: { id: ctx.noteId } });
    expect(row?.noteKind).toBe(LEGAL_NOTE_KIND);
    expect(row?.status).toBe('DRAFT');
    expect(row?.caseId).toBeNull();
    expect(row?.signedAt).toBeNull();
    expect(row?.signedById).toBeNull();
    expect(row?.signerLicenceId).toBeNull();
    expect(row?.contentHash).toBeNull();
  });

  it('does not create a Case row for WP-170 flows', async () => {
    const ctx = fixture();
    if (!ctx) return;
    const cases = await prisma.case.findMany({
      where: { tenantId: ctx.tenantId, OR: [{ encounterId: ctx.encounterId }, { consultationNoteId: ctx.noteId }] },
    });
    expect(cases).toHaveLength(0);
  });

  it('persists NoteSection rows individually with encrypted bodyEnc (non-plaintext)', async () => {
    const ctx = fixture();
    if (!ctx) return;
    const narrative = 'Persistent HPI narrative for WP-170';
    await service.updateSection(ctx.tenantId, ctx.noteId, LegalNoteSection.HPI, ctx.actor, {
      narrative,
      aiAssisted: false,
    });

    const row = await prisma.noteSection.findFirst({
      where: { noteId: ctx.noteId, section: LegalNoteSection.HPI },
    });
    expect(row).toBeTruthy();
    expect(row!.authoredById).toBe(ctx.clinicianId);
    expect(row!.aiAssisted).toBe(false);

    const bodyUtf8 = Buffer.from(row!.bodyEnc).toString('utf8');
    expect(bodyUtf8).not.toContain(narrative);
    expect(row!.bodyEnc.length).toBeGreaterThan(0);

    const structuredJson = JSON.stringify(row!.structured);
    expect(structuredJson).not.toContain(narrative);

    const api = await service.getNote(ctx.tenantId, ctx.noteId);
    expect(api.sections.find((s) => s.section === LegalNoteSection.HPI)?.narrative).toBe(narrative);
  });

  it('stores only non-narrative metadata in structured JSON', async () => {
    const ctx = fixture();
    if (!ctx) return;
    const row = await prisma.noteSection.findFirst({
      where: { noteId: ctx.noteId, section: LegalNoteSection.HPI },
    });
    const structured = row!.structured as Record<string, unknown>;
    expect(structured.source).toBe('clinician');
    expect(Object.values(structured).every((value) => typeof value !== 'object' || value === null)).toBe(true);
    for (const value of Object.values(structured)) {
      if (typeof value === 'string') {
        expect(value).not.toMatch(/Persistent HPI narrative/);
      }
    }
  });

  it('supports exactly the five canonical section identifiers', async () => {
    const ctx = fixture();
    if (!ctx) return;
    const canonical = [
      LegalNoteSection.ChiefComplaint,
      LegalNoteSection.HPI,
      LegalNoteSection.Histories,
      LegalNoteSection.PhysicalExamination,
      LegalNoteSection.MDM,
    ];
    for (const section of canonical) {
      await service.updateSection(ctx.tenantId, ctx.noteId, section, ctx.actor, {
        narrative: `${section} persisted text`,
        aiAssisted: section === LegalNoteSection.ChiefComplaint,
      });
    }
    const rows = await prisma.noteSection.findMany({ where: { noteId: ctx.noteId } });
    expect(rows.map((row) => row.section).sort()).toEqual([...canonical].sort());
  });

  it('enforces UNIQUE(noteId, section) at the database', async () => {
    const ctx = fixture();
    if (!ctx) return;
    await expect(
      prisma.noteSection.create({
        data: {
          tenantId: ctx.tenantId,
          noteId: ctx.noteId,
          section: LegalNoteSection.HPI,
          bodyEnc: crypto.encryptNarrativeForStorage('duplicate attempt'),
          structured: { source: 'test' },
          authoredById: ctx.clinicianId,
          aiAssisted: false,
          createdBy: ctx.clinicianId,
          updatedBy: ctx.clinicianId,
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
  });

  it('reports incomplete for 0–4 valid non-empty sections and complete for all five', async () => {
    const ctx = fixture();
    if (!ctx) return;
    const freshEncounter = await prisma.encounter.create({
      data: {
        tenantId: ctx.tenantId,
        visitId: (await prisma.encounter.findUnique({ where: { id: ctx.encounterId } }))!.visitId!,
        startAt: new Date(),
        createdBy: `wp170-partial-${suffix}`,
      },
    });
    const partialNote = await service.createForEncounter(
      ctx.tenantId,
      freshEncounter.id,
      ctx.actor,
      {},
    );

    let completeness = await service.getCompleteness(ctx.tenantId, partialNote.id);
    expect(completeness.presentCount).toBe(0);
    expect(completeness.complete).toBe(false);

    await service.updateSection(ctx.tenantId, partialNote.id, LegalNoteSection.ChiefComplaint, ctx.actor, {
      narrative: 'Headache',
    });
    completeness = await service.getCompleteness(ctx.tenantId, partialNote.id);
    expect(completeness.presentCount).toBe(1);
    expect(completeness.complete).toBe(false);

    for (const section of [
      LegalNoteSection.HPI,
      LegalNoteSection.Histories,
      LegalNoteSection.PhysicalExamination,
    ]) {
      await service.updateSection(ctx.tenantId, partialNote.id, section, ctx.actor, {
        narrative: `${section} text`,
      });
    }
    completeness = await service.getCompleteness(ctx.tenantId, partialNote.id);
    expect(completeness.presentCount).toBe(4);
    expect(completeness.complete).toBe(false);

    await service.updateSection(ctx.tenantId, partialNote.id, LegalNoteSection.MDM, ctx.actor, {
      narrative: 'Shared decision making documented by clinician.',
    });
    completeness = await service.getCompleteness(ctx.tenantId, partialNote.id);
    expect(completeness.presentCount).toBe(5);
    expect(completeness.complete).toBe(true);

    await prisma.noteSection.deleteMany({ where: { noteId: partialNote.id } });
    await prisma.consultationNote.deleteMany({ where: { id: partialNote.id } });
    await prisma.encounter.delete({ where: { id: freshEncounter.id } });
  });

  it('keeps note incomplete when encrypted section narrative is empty', async () => {
    const ctx = fixture();
    if (!ctx) return;
    const emptyEncounter = await prisma.encounter.create({
      data: {
        tenantId: ctx.tenantId,
        visitId: (await prisma.encounter.findUnique({ where: { id: ctx.encounterId } }))!.visitId!,
        startAt: new Date(),
        createdBy: `wp170-empty-${suffix}`,
      },
    });
    const emptyNote = await service.createForEncounter(ctx.tenantId, emptyEncounter.id, ctx.actor, {});

    await service.updateSection(ctx.tenantId, emptyNote.id, LegalNoteSection.MDM, ctx.actor, {
      narrative: '   ',
    });
    const completeness = await service.getCompleteness(ctx.tenantId, emptyNote.id);
    expect(completeness.complete).toBe(false);
    expect(completeness.missingSections).toContain(LegalNoteSection.MDM);

    await prisma.noteSection.deleteMany({ where: { noteId: emptyNote.id } });
    await prisma.consultationNote.deleteMany({ where: { id: emptyNote.id } });
    await prisma.encounter.delete({ where: { id: emptyEncounter.id } });
  });

  it('persists aiAssisted true and false independently of authoredById clinician', async () => {
    const ctx = fixture();
    if (!ctx) return;
    await service.updateSection(ctx.tenantId, ctx.noteId, LegalNoteSection.PhysicalExamination, ctx.actor, {
      narrative: 'Exam findings',
      aiAssisted: true,
    });
    let row = await prisma.noteSection.findFirst({
      where: { noteId: ctx.noteId, section: LegalNoteSection.PhysicalExamination },
    });
    expect(row?.aiAssisted).toBe(true);
    expect(row?.authoredById).toBe(ctx.clinicianId);

    await service.updateSection(ctx.tenantId, ctx.noteId, LegalNoteSection.PhysicalExamination, ctx.actor, {
      narrative: 'Clinician revised exam',
      aiAssisted: false,
    });
    row = await prisma.noteSection.findFirst({
      where: { noteId: ctx.noteId, section: LegalNoteSection.PhysicalExamination },
    });
    expect(row?.aiAssisted).toBe(false);
    expect(row?.authoredById).toBe(ctx.clinicianId);
  });
});
