import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditEventWriter } from '../../../fhir/services/audit-event.writer';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  CONSULTATION_NOTE_KIND,
  SIGNED_NOTE_STATUS,
} from '../consultation-note.constants';
import { ListPriorNotesQueryDto } from '../dto/list-prior-notes.query.dto';
import {
  buildPriorNoteView,
  PriorSignedNoteView,
} from './prior-notes.mapper';

export type ListPriorNotesInput = {
  tenantId: string;
  patientId: string;
  actor: string;
  query: ListPriorNotesQueryDto;
};

/**
 * WP-176 — Continuity of care: prior signed consultation notes for a patient.
 * Uses emirates_id_hash for cross-visit identity (WP-167). Never returns drafts or SOAP notes.
 */
@Injectable()
export class ContinuityOfCareService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditEventWriter,
  ) {}

  async listPriorSignedNotes(
    input: ListPriorNotesInput,
  ): Promise<{ data: PriorSignedNoteView[]; meta: { count: number; patientId: string } }> {
    const { tenantId, patientId, actor, query } = input;
    const summaryOnly = query.summary !== false;

    const anchorPatient = await this.prisma.patient.findFirst({
      where: { id: patientId, tenantId, deletedAt: null },
      select: { id: true, emiratesIdHash: true },
    });
    if (!anchorPatient) {
      throw new NotFoundException(`Patient ${patientId} not found`);
    }

    const relatedPatients = await this.prisma.patient.findMany({
      where: {
        tenantId,
        emiratesIdHash: anchorPatient.emiratesIdHash,
        deletedAt: null,
      },
      select: { id: true },
    });
    const patientIds = relatedPatients.map((p) => p.id);

    const signedAtFilter =
      query.before || query.after
        ? {
            ...(query.before ? { lt: new Date(query.before) } : {}),
            ...(query.after ? { gt: new Date(query.after) } : {}),
          }
        : undefined;

    const notes = await this.prisma.consultationNote.findMany({
      where: {
        tenantId,
        noteKind: CONSULTATION_NOTE_KIND,
        status: SIGNED_NOTE_STATUS,
        deletedAt: null,
        signedAt: { not: null, ...signedAtFilter },
        visit: {
          patientId: { in: patientIds },
          deletedAt: null,
          ...(query.department ? { department: query.department } : {}),
          ...(query.excludeVisitId ? { id: { not: query.excludeVisitId } } : {}),
        },
      },
      include: {
        visit: { select: { department: true } },
        sections: {
          where: { deletedAt: null },
          orderBy: { section: 'asc' },
        },
        serviceOrders: {
          where: { deletedAt: null },
          select: { description: true },
          orderBy: { orderedAt: 'asc' },
        },
      },
      orderBy: { signedAt: 'desc' },
    });

    const data = notes.map((note) =>
      buildPriorNoteView({
        note,
        visit: note.visit,
        sections: note.sections,
        serviceOrders: note.serviceOrders,
        summaryOnly,
      }),
    );

    await this.audit.append({
      tenantId,
      action: 'continuity.prior_notes.read',
      actor,
      detail: JSON.stringify({
        patientId,
        emiratesIdHash: anchorPatient.emiratesIdHash,
        returnedNoteIds: data.map((n) => n.noteId),
        filters: {
          department: query.department ?? null,
          before: query.before ?? null,
          after: query.after ?? null,
          excludeVisitId: query.excludeVisitId ?? null,
          summary: summaryOnly,
        },
      }),
    });

    return {
      data,
      meta: { count: data.length, patientId },
    };
  }
}
