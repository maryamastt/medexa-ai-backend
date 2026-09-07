import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../infrastructure/prisma/prisma.service';
import { isUuid } from '../../common/tenancy/tenant-context';
import { AuthenticatedAccount } from '../accounts/accounts.service';
import { ConsultationNoteStatus } from '../ambient-listening/ambient-listening.enums';
import {
  ConsultationNoteDraftStatus,
  isLegalNoteSection,
  LEGAL_NOTE_KIND,
  LegalNoteSection,
  SOAP_NOTE_KIND,
  ADDENDUM_NOTE_KIND,
} from './consultation-note.constants';
import { ADDENDUM_NOTE_STATUS } from './documentation-query.constants';
import { CreateConsultationNoteDto } from './dto/create-consultation-note.dto';
import { UpdateNoteSectionDto } from './dto/update-note-section.dto';
import { ConsultationNoteCompletenessService } from './services/consultation-note-completeness.service';
import { ConsultationNoteDraftMapperService } from './services/consultation-note-draft-mapper.service';
import { ConsultationNoteSectionCryptoService } from './services/consultation-note-section-crypto.service';

type NoteWithSections = Prisma.ConsultationNoteGetPayload<{ include: { sections: true } }>;

@Injectable()
export class ConsultationNoteService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: ConsultationNoteSectionCryptoService,
    private readonly completeness: ConsultationNoteCompletenessService,
    private readonly draftMapper: ConsultationNoteDraftMapperService,
  ) {}

  async createForEncounter(
    tenantId: string,
    encounterId: string,
    actor: AuthenticatedAccount,
    dto: CreateConsultationNoteDto,
  ) {
    const clinicianId = this.resolveClinicianId(actor, dto.clinicianId);
    const encounter = await this.requireEncounter(tenantId, encounterId);
    if (!encounter.visitId) {
      throw new BadRequestException('Encounter has no visitId — required for consultation notes.');
    }
    if (dto.visitId && dto.visitId !== encounter.visitId) {
      throw new BadRequestException('visitId does not match the encounter visit.');
    }

    let note = await this.findDraftLegalNote(tenantId, encounterId);
    if (!note) {
      note = await this.prisma.consultationNote.create({
        data: {
          tenantId,
          visitId: encounter.visitId,
          encounterId,
          noteKind: LEGAL_NOTE_KIND,
          status: ConsultationNoteDraftStatus.DRAFT,
          caseId: null,
          signedAt: null,
          signedById: null,
          signerLicenceId: null,
          contentHash: null,
          createdBy: clinicianId,
          updatedBy: clinicianId,
        },
        include: { sections: true },
      });
    }

    if (dto.initializeFromReviewedSoap) {
      await this.seedFromReviewedSoap(tenantId, note.id, clinicianId);
      note = await this.requireNote(tenantId, note.id);
    }

    return this.serializeNote(note);
  }

  async getNote(tenantId: string, noteId: string) {
    const note = await this.requireNote(tenantId, noteId);
    return this.serializeNote(note);
  }

  async updateSection(
    tenantId: string,
    noteId: string,
    sectionKey: string,
    actor: AuthenticatedAccount,
    dto: UpdateNoteSectionDto,
  ) {
    await this.assertSubmittedAddendumImmutable(tenantId, noteId);
    if (!isLegalNoteSection(sectionKey)) {
      throw new BadRequestException(`Unsupported section "${sectionKey}".`);
    }
    const clinicianId = this.resolveClinicianId(actor);
    const note = await this.requireEditableNote(tenantId, noteId);
    const narrative = dto.narrative.trim();
    const aiAssisted = dto.aiAssisted ?? false;
    const bodyEnc = this.crypto.encryptNarrativeForStorage(narrative);

    await this.prisma.noteSection.upsert({
      where: {
        uniq_note_section_note_section: {
          noteId: note.id,
          section: sectionKey,
        },
      },
      create: {
        tenantId,
        noteId: note.id,
        section: sectionKey,
        bodyEnc,
        structured: { source: 'clinician' } as Prisma.InputJsonValue,
        authoredById: clinicianId,
        aiAssisted,
        createdBy: clinicianId,
        updatedBy: clinicianId,
      },
      update: {
        bodyEnc,
        authoredById: clinicianId,
        aiAssisted,
        updatedBy: clinicianId,
      },
    });

    await this.prisma.consultationNote.update({
      where: { id: note.id },
      data: { updatedBy: clinicianId },
    });

    const refreshed = await this.requireNote(tenantId, noteId);
    return this.serializeNote(refreshed);
  }

  getCompleteness(tenantId: string, noteId: string) {
    return this.buildCompleteness(tenantId, noteId);
  }

  async assertConsultationNoteComplete(tenantId: string, noteId: string) {
    const note = await this.requireNote(tenantId, noteId);
    const rows = note.sections.map((row) => ({
      section: row.section,
      bodyEnc: row.bodyEnc,
      narrative: this.crypto.decryptNarrative(row.bodyEnc).trim(),
    }));
    const evaluated = this.completeness.evaluate(
      note.id,
      rows,
    );
    if (!evaluated.complete) {
      throw new BadRequestException(
        `Consultation note incomplete: missing ${evaluated.missingSections.join(', ')}`,
      );
    }
    return evaluated;
  }

  private async buildCompleteness(tenantId: string, noteId: string) {
    const note = await this.requireNote(tenantId, noteId);
    const rows = note.sections.map((row) => ({
      section: row.section,
      bodyEnc: row.bodyEnc,
      narrative: this.crypto.decryptNarrative(row.bodyEnc).trim(),
    }));
    return this.completeness.evaluate(note.id, rows);
  }

  private async seedFromReviewedSoap(
    tenantId: string,
    noteId: string,
    clinicianId: string,
  ) {
    const note = await this.requireNote(tenantId, noteId);
    const soapNote = await this.prisma.consultationNote.findFirst({
      where: {
        tenantId,
        encounterId: note.encounterId,
        noteKind: SOAP_NOTE_KIND,
        deletedAt: null,
      },
      include: { sections: true },
      orderBy: { updatedAt: 'desc' },
    });
    if (!soapNote?.sections.length) return;

    const seeds = this.draftMapper.mapFromSoapSections(soapNote.sections);
    for (const seed of seeds) {
      const existing = note.sections.find((row) => row.section === seed.section);
      const existingText = existing
        ? this.crypto.decryptNarrative(existing.bodyEnc).trim()
        : '';
      if (existingText) continue;

      await this.prisma.noteSection.upsert({
        where: {
          uniq_note_section_note_section: {
            noteId,
            section: seed.section,
          },
        },
        create: {
          tenantId,
          noteId,
          section: seed.section,
          bodyEnc: this.crypto.encryptNarrativeForStorage(seed.narrative),
          structured: seed.structured,
          authoredById: clinicianId,
          aiAssisted: seed.aiAssisted,
          createdBy: clinicianId,
          updatedBy: clinicianId,
        },
        update: {},
      });
    }
  }

  private serializeNote(note: NoteWithSections) {
    const sections = LegalNoteSectionValues().map((section) => {
      const row = note.sections.find((item) => item.section === section);
      const narrative = row ? this.crypto.decryptNarrative(row.bodyEnc) : '';
      return {
        section,
        narrative,
        present: narrative.trim().length > 0,
        aiAssisted: row?.aiAssisted ?? false,
        authoredById: row?.authoredById ?? null,
        updatedAt: row?.updatedAt?.toISOString() ?? null,
      };
    });
    const completeness = this.completeness.evaluate(
      note.id,
      note.sections.map((row) => ({
        section: row.section,
        narrative: this.crypto.decryptNarrative(row.bodyEnc).trim(),
      })),
    );
    return {
      id: note.id,
      tenantId: note.tenantId,
      visitId: note.visitId,
      encounterId: note.encounterId,
      noteKind: note.noteKind,
      status: note.status,
      caseId: note.caseId,
      signedAt: note.signedAt?.toISOString() ?? null,
      signedById: note.signedById,
      signerLicenceId: note.signerLicenceId,
      contentHash: note.contentHash
        ? Buffer.from(note.contentHash).toString('hex')
        : null,
      sections,
      completeness,
      readyForSignature: completeness.complete && note.status === ConsultationNoteDraftStatus.DRAFT,
    };
  }

  private async findDraftLegalNote(tenantId: string, encounterId: string) {
    return this.prisma.consultationNote.findFirst({
      where: {
        tenantId,
        encounterId,
        noteKind: LEGAL_NOTE_KIND,
        status: ConsultationNoteDraftStatus.DRAFT,
        deletedAt: null,
        signedAt: null,
      },
      include: { sections: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  private async requireNote(tenantId: string, noteId: string): Promise<NoteWithSections> {
    const note = await this.prisma.consultationNote.findFirst({
      where: { id: noteId, deletedAt: null },
      include: { sections: { where: { deletedAt: null } } },
    });
    if (!note) throw new NotFoundException(`Consultation note ${noteId} not found.`);
    if (note.tenantId !== tenantId) {
      throw new ForbiddenException('Consultation note belongs to another tenant.');
    }
    if (note.noteKind !== LEGAL_NOTE_KIND) {
      throw new BadRequestException('Note is not a legal consultation note.');
    }
    return note;
  }

  private async assertSubmittedAddendumImmutable(tenantId: string, noteId: string) {
    const note = await this.prisma.consultationNote.findFirst({
      where: { id: noteId, tenantId, deletedAt: null },
    });
    if (!note) {
      throw new NotFoundException(`Consultation note ${noteId} not found.`);
    }
    if (note.noteKind === ADDENDUM_NOTE_KIND && note.status === ADDENDUM_NOTE_STATUS) {
      throw new BadRequestException('Submitted addendum responses cannot be edited.');
    }
  }

  private async requireEditableNote(tenantId: string, noteId: string) {
    const note = await this.requireNote(tenantId, noteId);
    if (note.status === ConsultationNoteStatus.SIGNED || note.signedAt) {
      throw new BadRequestException('Signed consultation notes cannot be edited.');
    }
    if (note.caseId) {
      throw new BadRequestException('Case-linked consultation notes cannot be edited in WP-170.');
    }
    return note;
  }

  private async requireEncounter(tenantId: string, encounterId: string) {
    const encounter = await this.prisma.encounter.findFirst({
      where: { id: encounterId, deletedAt: null },
    });
    if (!encounter) throw new NotFoundException(`Encounter ${encounterId} not found.`);
    if (encounter.tenantId !== tenantId) {
      throw new ForbiddenException('Encounter belongs to another tenant.');
    }
    return encounter;
  }

  private resolveClinicianId(actor: AuthenticatedAccount, override?: string): string {
    const candidate = (override ?? actor.id ?? '').trim();
    if (!isUuid(candidate)) {
      throw new BadRequestException('A valid clinician AppUser id is required.');
    }
    return candidate;
  }
}

function LegalNoteSectionValues(): LegalNoteSection[] {
  return [
    LegalNoteSection.ChiefComplaint,
    LegalNoteSection.HPI,
    LegalNoteSection.Histories,
    LegalNoteSection.PhysicalExamination,
    LegalNoteSection.MDM,
  ];
}

export type ConsultationNoteCompletenessResult = ReturnType<
  ConsultationNoteCompletenessService['evaluate']
>;
