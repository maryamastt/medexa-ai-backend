import { Injectable, Logger } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import type { ConsultationNote, NoteSection, ServiceOrder } from '@prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import { decryptPhi } from '../../infrastructure/database/phi-crypto';
import { ConsultationNoteStatus } from '../ambient-listening/ambient-listening.enums';
import {
  domainRuleViolation,
  missingTenant,
  notFoundError,
} from '../encounters/common/api-error';
import type { NoteExportFormat } from './dto/export-note-query.dto';

/** WP-170 five-section keys when present on NoteSection.section. */
const CONSULTATION_SECTION_KEYS = [
  'CHIEF_COMPLAINT',
  'HPI',
  'HISTORIES',
  'PHYSICAL_EXAMINATION',
  'MDM',
  'PLAN',
] as const;

type NoteWithRelations = ConsultationNote & {
  sections: NoteSection[];
  addenda: Array<
    ConsultationNote & {
      sections: NoteSection[];
    }
  >;
  serviceOrders: ServiceOrder[];
  signedBy: { id: string; cognitoSub: string; displayName: string | null } | null;
};

export type NoteExportResult = {
  contentType: string;
  body: Record<string, unknown>;
};

@Injectable()
export class NotesExportService {
  private readonly logger = new Logger(NotesExportService.name);

  constructor(private readonly prisma: PrismaService) {}

  async export(
    noteId: string,
    tenantId: string | undefined,
    actor: string,
    format: NoteExportFormat,
  ): Promise<NoteExportResult> {
    const tid = this.requireTenant(tenantId);
    const note = await this.loadNote(tid, noteId);
    this.assertSigned(note);

    const payload = this.composeJsonExport(note, actor);
    const renderedDocumentId = this.registerDocumentRoomStub(note.id, tid, payload);
    payload.renderedDocumentId = renderedDocumentId;

    if (format === 'fhir') {
      return {
        contentType: 'application/fhir+json',
        body: this.toFhirComposition(note, payload),
      };
    }

    return {
      contentType: 'application/json',
      body: payload,
    };
  }

  private requireTenant(tenantId?: string): string {
    if (!tenantId) throw missingTenant();
    return tenantId;
  }

  private async loadNote(tenantId: string, noteId: string): Promise<NoteWithRelations> {
    const note = await this.prisma.consultationNote.findFirst({
      where: { id: noteId, tenantId, deletedAt: null },
      include: {
        sections: { where: { deletedAt: null }, orderBy: { section: 'asc' } },
        addenda: {
          where: { deletedAt: null, status: ConsultationNoteStatus.SIGNED },
          orderBy: { signedAt: 'asc' },
          include: {
            sections: { where: { deletedAt: null }, orderBy: { section: 'asc' } },
          },
        },
        serviceOrders: {
          where: { deletedAt: null },
          orderBy: { orderedAt: 'asc' },
        },
        signedBy: {
          select: { id: true, cognitoSub: true, displayName: true },
        },
      },
    });
    if (!note) {
      throw notFoundError(`Consultation note ${noteId} not found for this tenant.`);
    }
    return note as NoteWithRelations;
  }

  private assertSigned(note: ConsultationNote): void {
    if (note.status !== ConsultationNoteStatus.SIGNED) {
      throw domainRuleViolation(
        `Consultation note ${note.id} is ${note.status}; only SIGNED notes may be exported.`,
        [{ noteId: note.id, status: note.status }],
      );
    }
  }

  private composeJsonExport(note: NoteWithRelations, actor: string): Record<string, unknown> {
    const sections = note.sections.map((row) => this.serializeSection(row));
    const consultationSections = this.mapConsultationSections(note.sections);

    return {
      noteId: note.id,
      visitId: note.visitId,
      encounterId: note.encounterId,
      caseId: note.caseId,
      noteKind: note.noteKind,
      parentNoteId: note.parentNoteId,
      status: note.status,
      signature: {
        signedAt: note.signedAt?.toISOString() ?? null,
        signedById: note.signedById,
        signerLicenceId: note.signerLicenceId,
        signedBy: note.signedBy
          ? {
              id: note.signedBy.id,
              cognitoSub: note.signedBy.cognitoSub,
              displayName: note.signedBy.displayName,
            }
          : null,
        contentHash: note.contentHash ? this.bytesToHex(note.contentHash) : null,
      },
      sections,
      consultationSections,
      addenda: note.addenda.map((addendum) => ({
        noteId: addendum.id,
        signedAt: addendum.signedAt?.toISOString() ?? null,
        signerLicenceId: addendum.signerLicenceId,
        sections: addendum.sections.map((row) => this.serializeSection(row)),
      })),
      orders: note.serviceOrders.map((order) => ({
        id: order.id,
        code: order.code,
        description: order.description,
        orderedAt: order.orderedAt.toISOString(),
        authorizationNumber: order.authorizationNumber,
        authRequirement: order.authRequirement,
        releaseState: order.releaseState,
        measuredSpan: {
          isTimeBased: order.isTimeBased,
          startedAt: order.startedAt?.toISOString() ?? null,
          endedAt: order.endedAt?.toISOString() ?? null,
          measuredMinutes: order.measuredMinutes,
          units: order.units,
          performedAt: order.performedAt?.toISOString() ?? null,
        },
      })),
      exportedAt: new Date().toISOString(),
      exportedBy: actor,
      // ponytail: Document Room render/register is OTHER-team; stub id only until integrated.
      documentRoom: { registered: true, stub: true },
    };
  }

  private serializeSection(row: NoteSection): Record<string, unknown> {
    const bodyBytes = Buffer.isBuffer(row.bodyEnc) ? row.bodyEnc : Buffer.from(row.bodyEnc);
    const body = decryptPhi(bodyBytes) ?? bodyBytes.toString('utf8');
    return {
      section: row.section,
      structured: row.structured,
      body,
      aiAssisted: row.aiAssisted,
      authoredById: row.authoredById,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private mapConsultationSections(
    sections: NoteSection[],
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const key of CONSULTATION_SECTION_KEYS) {
      const row = sections.find((s) => s.section === key);
      if (row) out[this.sectionExportKey(key)] = this.serializeSection(row);
    }
    return out;
  }

  private sectionExportKey(section: string): string {
    return section
      .toLowerCase()
      .split('_')
      .map((part, index) => (index === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1)))
      .join('');
  }

  private bytesToHex(value: Buffer | Uint8Array): string {
    return (Buffer.isBuffer(value) ? value : Buffer.from(value)).toString('hex');
  }

  private toFhirComposition(
    note: NoteWithRelations,
    payload: Record<string, unknown>,
  ): Record<string, unknown> {
    const sections = (payload.sections as Array<Record<string, unknown>>) ?? [];
    return {
      resourceType: 'Composition',
      id: note.id,
      status: 'final',
      type: {
        coding: [{ system: 'http://loinc.org', code: '11488-4', display: 'Consult note' }],
      },
      subject: { reference: `Patient/${note.visitId}` },
      date: note.signedAt?.toISOString(),
      author: note.signerLicenceId
        ? [{ identifier: { value: note.signerLicenceId } }]
        : [],
      title: `Consultation note ${note.id}`,
      section: sections.map((entry) => ({
        title: String(entry.section ?? 'section'),
        text: { div: String(entry.body ?? '') },
        entry: [{ reference: `#section-${String(entry.section)}` }],
      })),
      extension: [
        {
          url: 'https://medexa.local/fhir/StructureDefinition/rendered-document-id',
          valueString: String(payload.renderedDocumentId ?? ''),
        },
      ],
    };
  }

  /** Document Room handoff stub — no bytes, no presigned URL (WP-177). */
  private registerDocumentRoomStub(
    noteId: string,
    tenantId: string,
    payload: Record<string, unknown>,
  ): string {
    const renderedDocumentId = randomUUID();
    const fingerprint = createHash('sha256')
      .update(JSON.stringify({ noteId, tenantId, exportedAt: payload.exportedAt }))
      .digest('hex')
      .slice(0, 16);
    this.logger.debug(
      `Document Room stub export noteId=${noteId} renderedDocumentId=${renderedDocumentId} fp=${fingerprint}`,
    );
    return renderedDocumentId;
  }
}
