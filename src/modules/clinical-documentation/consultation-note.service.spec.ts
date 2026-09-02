import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ConsultationNoteStatus } from '../ambient-listening/ambient-listening.enums';
import {
  LEGAL_NOTE_KIND,
  LegalNoteSection,
  SOAP_NOTE_KIND,
} from './consultation-note.constants';
import { ConsultationNoteService } from './consultation-note.service';
import { ConsultationNoteCompletenessService } from './services/consultation-note-completeness.service';
import { ConsultationNoteDraftMapperService } from './services/consultation-note-draft-mapper.service';
import { ConsultationNoteSectionCryptoService } from './services/consultation-note-section-crypto.service';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ENCOUNTER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const VISIT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const CLINICIAN_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const NOTE_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';

describe('ConsultationNoteService (WP-170)', () => {
  const actor = {
    id: CLINICIAN_ID,
    email: 'clinician@test.local',
    firstName: 'Clin',
    lastName: 'Ician',
    tenant: { id: TENANT_A, name: 'Tenant A', slug: 'tenant-a' },
    role: { name: 'CLINICIAN' },
    permissions: ['*'],
  };

  let store: ReturnType<typeof createStore>;
  let service: ConsultationNoteService;
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    store = createStore();
    service = new ConsultationNoteService(
      store.prisma as never,
      new ConsultationNoteSectionCryptoService(),
      new ConsultationNoteCompletenessService(),
      new ConsultationNoteDraftMapperService(),
    );
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  it('creates a legal note distinct from SOAP', async () => {
    const result = await service.createForEncounter(TENANT_A, ENCOUNTER_ID, actor, {});
    expect(result.noteKind).toBe(LEGAL_NOTE_KIND);
    expect(result.status).toBe('DRAFT');
    expect(result.caseId).toBeNull();
    expect(result.signedAt).toBeNull();
    expect(result.signedById).toBeNull();
    expect(result.contentHash).toBeNull();
  });

  it('rejects unsupported section updates', async () => {
    await service.createForEncounter(TENANT_A, ENCOUNTER_ID, actor, {});
    await expect(
      service.updateSection(TENANT_A, NOTE_ID, 'Assessment', actor, { narrative: 'x' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('enforces tenant isolation on read and update', async () => {
    await service.createForEncounter(TENANT_A, ENCOUNTER_ID, actor, {});
    await expect(service.getNote(TENANT_B, NOTE_ID)).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.updateSection(TENANT_B, NOTE_ID, LegalNoteSection.HPI, actor, { narrative: 'x' }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('validates encounter visitId and rejects mismatched visitId input', async () => {
    await expect(
      service.createForEncounter(TENANT_A, ENCOUNTER_ID, actor, {
        visitId: '99999999-9999-4999-8999-999999999999',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('prevents duplicate section rows via upsert unique contract', async () => {
    await service.createForEncounter(TENANT_A, ENCOUNTER_ID, actor, {});
    await service.updateSection(TENANT_A, NOTE_ID, LegalNoteSection.HPI, actor, {
      narrative: 'Initial HPI',
    });
    await service.updateSection(TENANT_A, NOTE_ID, LegalNoteSection.HPI, actor, {
      narrative: 'Updated HPI',
    });
    expect(store.sections.filter((row) => row.section === LegalNoteSection.HPI)).toHaveLength(1);
    const note = await service.getNote(TENANT_A, NOTE_ID);
    expect(note.sections.find((s) => s.section === LegalNoteSection.HPI)?.narrative).toBe(
      'Updated HPI',
    );
  });

  it('tracks completeness from persisted sections only', async () => {
    await service.createForEncounter(TENANT_A, ENCOUNTER_ID, actor, {});
    await service.updateSection(TENANT_A, NOTE_ID, LegalNoteSection.ChiefComplaint, actor, {
      narrative: 'Headache',
    });
    const partial = await service.getCompleteness(TENANT_A, NOTE_ID);
    expect(partial.presentCount).toBe(1);
    expect(partial.complete).toBe(false);

    for (const section of [
      LegalNoteSection.HPI,
      LegalNoteSection.Histories,
      LegalNoteSection.PhysicalExamination,
      LegalNoteSection.MDM,
    ]) {
      await service.updateSection(TENANT_A, NOTE_ID, section, actor, {
        narrative: `${section} narrative`,
      });
    }
    const complete = await service.getCompleteness(TENANT_A, NOTE_ID);
    expect(complete.presentCount).toBe(5);
    expect(complete.complete).toBe(true);
  });

  it('keeps note incomplete when a section narrative is empty', async () => {
    await service.createForEncounter(TENANT_A, ENCOUNTER_ID, actor, {});
    await service.updateSection(TENANT_A, NOTE_ID, LegalNoteSection.MDM, actor, {
      narrative: '   ',
    });
    const result = await service.getCompleteness(TENANT_A, NOTE_ID);
    expect(result.complete).toBe(false);
    expect(result.missingSections).toContain(LegalNoteSection.MDM);
  });

  it('sets authoredById to clinician and aiAssisted false for clinician-only edits', async () => {
    await service.createForEncounter(TENANT_A, ENCOUNTER_ID, actor, {});
    await service.updateSection(TENANT_A, NOTE_ID, LegalNoteSection.HPI, actor, {
      narrative: 'Clinician HPI',
    });
    const row = store.sections.find((item) => item.section === LegalNoteSection.HPI);
    expect(row?.authoredById).toBe(CLINICIAN_ID);
    expect(row?.aiAssisted).toBe(false);
  });

  it('marks SOAP-seeded sections aiAssisted and never fabricates MDM', async () => {
    store.soapSections = [
      {
        section: 'SUBJECTIVE',
        structured: {
          chiefComplaint: 'Cough',
          historyOfIllness: 'Two weeks',
          pastMedicalHistory: 'HTN',
          medications: 'Amlodipine',
          allergies: 'None',
        },
      },
      {
        section: 'OBJECTIVE',
        structured: { physicalExam: 'Clear lungs' },
      },
      {
        section: 'ASSESSMENT',
        structured: { diagnosis: 'Bronchitis', findings: 'Wheezing' },
      },
    ];
    await service.createForEncounter(TENANT_A, ENCOUNTER_ID, actor, {
      initializeFromReviewedSoap: true,
    });
    expect(store.sections.some((row) => row.section === LegalNoteSection.MDM)).toBe(false);
    expect(store.sections.every((row) => row.aiAssisted)).toBe(true);
  });

  it('encrypts section narrative in bodyEnc and does not log clear narrative', async () => {
    await service.createForEncounter(TENANT_A, ENCOUNTER_ID, actor, {});
    const narrative = 'Sensitive patient narrative';
    await service.updateSection(TENANT_A, NOTE_ID, LegalNoteSection.HPI, actor, { narrative });
    const stored = store.sections[0].bodyEnc as Buffer;
    expect(stored.toString('utf8')).not.toContain(narrative);
    expect(stored.length).toBeGreaterThan(28);
    const serialized = await service.getNote(TENANT_A, NOTE_ID);
    expect(serialized.sections.find((s) => s.section === LegalNoteSection.HPI)?.narrative).toBe(
      narrative,
    );
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain(narrative);
  });

  it('does not sign, create case, or set contentHash in WP-170 flows', async () => {
    const result = await service.createForEncounter(TENANT_A, ENCOUNTER_ID, actor, {});
    expect(result.status).not.toBe(ConsultationNoteStatus.SIGNED);
    expect(result.caseId).toBeNull();
    expect(result.contentHash).toBeNull();
    expect(store.note.status).toBe('DRAFT');
    expect(store.note.signedAt).toBeNull();
  });

  it('rejects section update when note is signed', async () => {
    await service.createForEncounter(TENANT_A, ENCOUNTER_ID, actor, {});
    store.note.status = ConsultationNoteStatus.SIGNED;
    store.note.signedAt = new Date();
    await expect(
      service.updateSection(TENANT_A, NOTE_ID, LegalNoteSection.HPI, actor, { narrative: 'x' }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});

function createStore() {
  const crypto = new ConsultationNoteSectionCryptoService();
  const sections: Array<{
    section: string;
    bodyEnc: Buffer;
    aiAssisted: boolean;
    authoredById: string;
    updatedAt: Date;
  }> = [];
  const note = {
    id: NOTE_ID,
    tenantId: TENANT_A,
    visitId: VISIT_ID,
    encounterId: ENCOUNTER_ID,
    noteKind: LEGAL_NOTE_KIND,
    status: 'DRAFT',
    caseId: null,
    signedAt: null as Date | null,
    signedById: null,
    signerLicenceId: null,
    contentHash: null,
  };
  let soapSections: Array<{ section: string; structured: Record<string, unknown> }> = [];

  const prisma = {
    encounter: {
      findFirst: jest.fn(async () => ({
        id: ENCOUNTER_ID,
        tenantId: TENANT_A,
        visitId: VISIT_ID,
      })),
    },
    consultationNote: {
      findFirst: jest.fn(async (args: { where: Record<string, unknown> }) => {
        if (args.where.noteKind === SOAP_NOTE_KIND) {
          return soapSections.length
            ? { id: 'soap-note', encounterId: ENCOUNTER_ID, noteKind: SOAP_NOTE_KIND, sections: soapSections }
            : null;
        }
        if (args.where.id === NOTE_ID || args.where.encounterId === ENCOUNTER_ID) {
          return { ...note, sections: [...sections] };
        }
        return null;
      }),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(note, data);
        return { ...note, sections: [...sections] };
      }),
      update: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        Object.assign(note, data);
        return { ...note, sections: [...sections] };
      }),
    },
    noteSection: {
      upsert: jest.fn(
        async ({
          where,
          create,
          update,
        }: {
          where: { uniq_note_section_note_section: { section: string } };
          create: Record<string, unknown>;
          update: Record<string, unknown>;
        }) => {
          const section = where.uniq_note_section_note_section.section;
          const existingIndex = sections.findIndex((row) => row.section === section);
          const payload = {
            section,
            bodyEnc: (update.bodyEnc ?? create.bodyEnc) as Buffer,
            aiAssisted: Boolean(update.aiAssisted ?? create.aiAssisted),
            authoredById: String(update.authoredById ?? create.authoredById),
            updatedAt: new Date(),
          };
          if (existingIndex >= 0) sections[existingIndex] = payload;
          else sections.push(payload);
          return payload;
        },
      ),
    },
  };

  return {
    prisma,
    sections,
    note,
    get soapSections() {
      return soapSections;
    },
    set soapSections(value: Array<{ section: string; structured: Record<string, unknown> }>) {
      soapSections = value;
    },
    crypto,
  };
}
