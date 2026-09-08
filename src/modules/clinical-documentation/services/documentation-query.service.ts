import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, QueryStatus } from '@prisma/client';
import { createHash } from 'crypto';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { isUuid } from '../../../common/tenancy/tenant-context';
import { AuthenticatedAccount } from '../../accounts/accounts.service';
import { ConsultationNoteStatus } from '../../ambient-listening/ambient-listening.enums';
import { LEGAL_NOTE_KIND } from '../consultation-note.constants';
import {
  ADDENDUM_NOTE_KIND,
  ADDENDUM_NOTE_STATUS,
  ADDENDUM_SECTION,
  DOCUMENTATION_QUERY_NOTIFICATION_KIND,
  isDocumentationQueryReason,
  WP175_AUDIT_ACTION,
} from '../documentation-query.constants';
import { RaiseDocumentationQueryDto } from '../dto/raise-documentation-query.dto';
import { RespondDocumentationQueryDto } from '../dto/respond-documentation-query.dto';
import { ConsultationNoteSectionCryptoService } from './consultation-note-section-crypto.service';
import { DocumentationQueryBlockerService } from './documentation-query-blocker.service';

export type DocumentationQueryView = {
  id: string;
  tenantId: string;
  caseId: string;
  noteId: string;
  reason: string;
  question: string;
  status: QueryStatus;
  raisedById: string;
  raisedAt: string;
  responseNoteId: string | null;
  respondedAt: string | null;
  closedAt: string | null;
  blocking: boolean;
  responseAddendum?: {
    id: string;
    noteKind: string;
    status: string;
    parentNoteId: string;
    clarification: string;
    authoredById: string;
    createdAt: string;
  };
};

@Injectable()
export class DocumentationQueryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: ConsultationNoteSectionCryptoService,
    private readonly blocker: DocumentationQueryBlockerService,
  ) {}

  async listForNote(tenantId: string, noteId: string): Promise<DocumentationQueryView[]> {
    await this.requireSignedParentNote(tenantId, noteId);
    const rows = await this.prisma.documentationQuery.findMany({
      where: { tenantId, noteId, deletedAt: null },
      orderBy: [{ raisedAt: 'asc' }],
      include: {
        responseNote: {
          include: { sections: { where: { deletedAt: null } } },
        },
      },
    });
    return rows.map((row) => this.serialize(row));
  }

  async getQuery(tenantId: string, queryId: string): Promise<DocumentationQueryView> {
    const row = await this.requireQuery(tenantId, queryId);
    return this.serialize(row);
  }

  async raiseQuery(
    tenantId: string,
    noteId: string,
    actor: AuthenticatedAccount,
    dto: RaiseDocumentationQueryDto,
  ): Promise<DocumentationQueryView> {
    const reviewerId = this.resolveActorId(actor);
    const question = dto.question.trim();
    if (!question) {
      throw new BadRequestException('question is required.');
    }
    if (!isDocumentationQueryReason(dto.reason)) {
      throw new BadRequestException('reason must be a canonical documentation query reason.');
    }

    const parent = await this.requireSignedParentNote(tenantId, noteId);
    if (!parent.caseId) {
      throw new BadRequestException('Signed consultation note has no linked Case.');
    }

    const raisedAt = new Date();
    const query = await this.prisma.$transaction(async (tx) => {
      const created = await tx.documentationQuery.create({
        data: {
          tenantId,
          caseId: parent.caseId!,
          noteId: parent.id,
          reason: dto.reason,
          question,
          status: QueryStatus.Open,
          raisedById: reviewerId,
          raisedAt,
          createdBy: reviewerId,
          updatedBy: reviewerId,
        },
        include: {
          responseNote: {
            include: { sections: { where: { deletedAt: null } } },
          },
        },
      });

      await this.appendAuditEvent(tx, {
        tenantId,
        caseId: parent.caseId!,
        action: WP175_AUDIT_ACTION.RAISED,
        actor: reviewerId,
        detail: {
          queryId: created.id,
          noteId: parent.id,
          reason: dto.reason,
          status: QueryStatus.Open,
          raisedAt: raisedAt.toISOString(),
        },
      });

      await this.notifyClinician(tx, {
        tenantId,
        caseId: parent.caseId!,
        noteId: parent.id,
        queryId: created.id,
        reason: dto.reason,
        raisedAt,
        parent,
      });

      return created;
    });

    return this.serialize(query);
  }

  async respondToQuery(
    tenantId: string,
    queryId: string,
    actor: AuthenticatedAccount,
    dto: RespondDocumentationQueryDto,
  ): Promise<DocumentationQueryView> {
    const clinicianId = this.resolveActorId(actor);
    const clarification = dto.clarification.trim();
    if (!clarification) {
      throw new BadRequestException('clarification is required.');
    }

    const respondedAt = new Date();

    const updated = await this.prisma.$transaction(async (tx) => {
      const query = await tx.documentationQuery.findFirst({
        where: { id: queryId, tenantId, deletedAt: null },
        include: {
          note: true,
          responseNote: {
            include: { sections: { where: { deletedAt: null } } },
          },
        },
      });
      if (!query) {
        throw new NotFoundException(`Documentation query ${queryId} not found.`);
      }
      if (query.status !== QueryStatus.Open) {
        throw new ConflictException('Documentation query is not open for response.');
      }
      if (query.responseNoteId) {
        throw new ConflictException('Documentation query already has a response note.');
      }

      const parent = query.note;
      this.assertSignedLegalNote(parent);
      await this.assertClinicianAuthorized(tenantId, parent.encounterId, clinicianId, parent.signedById);

      const addendum = await tx.consultationNote.create({
        data: {
          tenantId,
          visitId: parent.visitId,
          encounterId: parent.encounterId,
          noteKind: ADDENDUM_NOTE_KIND,
          parentNoteId: parent.id,
          status: ADDENDUM_NOTE_STATUS,
          caseId: null,
          signedAt: null,
          signedById: null,
          signerLicenceId: null,
          contentHash: null,
          createdBy: clinicianId,
          updatedBy: clinicianId,
        },
      });

      const bodyEnc = this.crypto.encryptNarrativeForStorage(clarification);
      await tx.noteSection.create({
        data: {
          tenantId,
          noteId: addendum.id,
          section: ADDENDUM_SECTION,
          bodyEnc,
          structured: { source: 'clinician', queryId: query.id } as Prisma.InputJsonValue,
          authoredById: clinicianId,
          aiAssisted: false,
          createdBy: clinicianId,
          updatedBy: clinicianId,
        },
      });

      const answered = await tx.documentationQuery.update({
        where: { id: query.id },
        data: {
          status: QueryStatus.Answered,
          responseNoteId: addendum.id,
          respondedAt,
          updatedBy: clinicianId,
        },
        include: {
          responseNote: {
            include: { sections: { where: { deletedAt: null } } },
          },
        },
      });

      await this.appendAuditEvent(tx, {
        tenantId,
        caseId: query.caseId,
        action: WP175_AUDIT_ACTION.ANSWERED,
        actor: clinicianId,
        detail: {
          queryId: query.id,
          noteId: parent.id,
          responseNoteId: addendum.id,
          status: QueryStatus.Answered,
          respondedAt: respondedAt.toISOString(),
        },
      });

      return answered;
    });

    return this.serialize(updated);
  }

  async closeQuery(
    tenantId: string,
    queryId: string,
    actor: AuthenticatedAccount,
  ): Promise<DocumentationQueryView> {
    const reviewerId = this.resolveActorId(actor);
    const closedAt = new Date();

    const updated = await this.prisma.$transaction(async (tx) => {
      const query = await tx.documentationQuery.findFirst({
        where: { id: queryId, tenantId, deletedAt: null },
        include: {
          note: true,
          responseNote: {
            include: { sections: { where: { deletedAt: null } } },
          },
        },
      });
      if (!query) {
        throw new NotFoundException(`Documentation query ${queryId} not found.`);
      }
      if (query.status !== QueryStatus.Answered) {
        throw new ConflictException('Only answered documentation queries can be closed.');
      }
      if (!query.responseNoteId || !query.respondedAt) {
        throw new BadRequestException('Answered query must have responseNoteId and respondedAt.');
      }
      const addendum = query.responseNote;
      if (!addendum || addendum.noteKind !== ADDENDUM_NOTE_KIND) {
        throw new BadRequestException('Response note must be an addendum.');
      }
      if (addendum.parentNoteId !== query.noteId) {
        throw new BadRequestException('Addendum parent does not match queried note.');
      }

      const closed = await tx.documentationQuery.update({
        where: { id: query.id },
        data: {
          status: QueryStatus.Closed,
          closedAt,
          updatedBy: reviewerId,
        },
        include: {
          responseNote: {
            include: { sections: { where: { deletedAt: null } } },
          },
        },
      });

      await this.appendAuditEvent(tx, {
        tenantId,
        caseId: query.caseId,
        action: WP175_AUDIT_ACTION.CLOSED,
        actor: reviewerId,
        detail: {
          queryId: query.id,
          noteId: query.noteId,
          responseNoteId: query.responseNoteId,
          status: QueryStatus.Closed,
          closedAt: closedAt.toISOString(),
        },
      });

      return closed;
    });

    return this.serialize(updated);
  }

  private async requireSignedParentNote(tenantId: string, noteId: string) {
    const note = await this.prisma.consultationNote.findFirst({
      where: { id: noteId, tenantId, deletedAt: null },
    });
    if (!note) {
      throw new NotFoundException(`Consultation note ${noteId} not found.`);
    }
    this.assertSignedLegalNote(note);
    return note;
  }

  private assertSignedLegalNote(note: {
    noteKind: string;
    status: string;
    signedAt: Date | null;
  }) {
    if (note.noteKind !== LEGAL_NOTE_KIND) {
      throw new BadRequestException('Documentation queries require a legal CONSULTATION note.');
    }
    if (note.status !== ConsultationNoteStatus.SIGNED || !note.signedAt) {
      throw new BadRequestException('Documentation queries can only be raised against signed notes.');
    }
  }

  private async requireQuery(tenantId: string, queryId: string) {
    const row = await this.prisma.documentationQuery.findFirst({
      where: { id: queryId, tenantId, deletedAt: null },
      include: {
        responseNote: {
          include: { sections: { where: { deletedAt: null } } },
        },
      },
    });
    if (!row) {
      throw new NotFoundException(`Documentation query ${queryId} not found.`);
    }
    return row;
  }

  private async assertClinicianAuthorized(
    tenantId: string,
    encounterId: string,
    clinicianId: string,
    signedById: string | null,
  ) {
    if (signedById && signedById === clinicianId) {
      return;
    }
    const encounter = await this.prisma.encounter.findFirst({
      where: { id: encounterId, tenantId, deletedAt: null },
    });
    if (!encounter) {
      throw new NotFoundException('Encounter not found for clinical authorization.');
    }
    if (encounter.clinicianId && encounter.clinicianId === clinicianId) {
      return;
    }
    throw new ForbiddenException('Clinician is not authorized to respond to this documentation query.');
  }

  private async notifyClinician(
    tx: Prisma.TransactionClient,
    input: {
      tenantId: string;
      caseId: string;
      noteId: string;
      queryId: string;
      reason: string;
      raisedAt: Date;
      parent: { encounterId: string; signedById: string | null };
    },
  ) {
    const encounter = await tx.encounter.findFirst({
      where: { id: input.parent.encounterId, tenantId: input.tenantId, deletedAt: null },
    });
    const clinicianId = input.parent.signedById ?? encounter?.clinicianId;
    if (!clinicianId || !isUuid(clinicianId)) {
      return;
    }
    const user = await tx.appUser.findFirst({
      where: { id: clinicianId, tenantId: input.tenantId, deletedAt: null },
    });
    if (!user) {
      return;
    }

    await tx.notification.create({
      data: {
        tenantId: input.tenantId,
        userId: clinicianId,
        kind: DOCUMENTATION_QUERY_NOTIFICATION_KIND,
        title: 'Documentation clarification required',
        detail: JSON.stringify({
          queryId: input.queryId,
          noteId: input.noteId,
          reason: input.reason,
          raisedAt: input.raisedAt.toISOString(),
        }),
        href: `/consultation-notes/${input.noteId}/documentation-queries`,
        unread: true,
      },
    });
  }

  private serialize(
    row: Prisma.DocumentationQueryGetPayload<{
      include: {
        responseNote: { include: { sections: true } };
      };
    }>,
  ): DocumentationQueryView {
    const blocking = this.blocker.isBlockingStatus(row.status);
    const section = row.responseNote?.sections.find((s) => s.section === ADDENDUM_SECTION);
    const clarification = section
      ? this.crypto.decryptNarrative(section.bodyEnc)
      : undefined;

    return {
      id: row.id,
      tenantId: row.tenantId,
      caseId: row.caseId,
      noteId: row.noteId,
      reason: row.reason,
      question: row.question,
      status: row.status,
      raisedById: row.raisedById,
      raisedAt: row.raisedAt.toISOString(),
      responseNoteId: row.responseNoteId,
      respondedAt: row.respondedAt?.toISOString() ?? null,
      closedAt: row.closedAt?.toISOString() ?? null,
      blocking,
      responseAddendum:
        row.responseNote && clarification != null
          ? {
              id: row.responseNote.id,
              noteKind: row.responseNote.noteKind,
              status: row.responseNote.status,
              parentNoteId: row.responseNote.parentNoteId ?? row.noteId,
              clarification,
              authoredById: section?.authoredById ?? '',
              createdAt: row.responseNote.createdAt.toISOString(),
            }
          : undefined,
    };
  }

  private resolveActorId(actor: AuthenticatedAccount): string {
    const candidate = (actor.id ?? '').trim();
    if (!isUuid(candidate)) {
      throw new BadRequestException('A valid AppUser id is required.');
    }
    return candidate;
  }

  private async appendAuditEvent(
    tx: Prisma.TransactionClient,
    input: {
      tenantId: string;
      caseId: string;
      action: string;
      actor: string;
      detail: Record<string, unknown>;
    },
  ) {
    const prev = await tx.auditEvent.findFirst({
      where: { tenantId: input.tenantId },
      orderBy: [{ sequence: 'desc' }, { createdAt: 'desc' }],
    });
    const sequence = (prev?.sequence ?? 0) + 1;
    const prevHash = prev?.contentHash ?? null;
    const detail = JSON.stringify(input.detail);
    const payload = `${input.tenantId}|${sequence}|${input.action}|${input.actor}|${detail}|${prevHash ?? ''}`;
    const contentHash = createHash('sha256').update(payload).digest('hex');

    await tx.auditEvent.create({
      data: {
        tenantId: input.tenantId,
        caseId: input.caseId,
        action: input.action,
        actor: input.actor,
        detail,
        sequence,
        contentHash,
        prevHash,
      },
    });
  }
}
