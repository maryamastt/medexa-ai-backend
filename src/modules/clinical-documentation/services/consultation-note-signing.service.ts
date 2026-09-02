import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CaseStatus, Prisma } from '@prisma/client';
import { createHash } from 'crypto';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { isUuid } from '../../../common/tenancy/tenant-context';
import { AuthenticatedAccount } from '../../accounts/accounts.service';
import { ConsultationNoteStatus } from '../../ambient-listening/ambient-listening.enums';
import {
  CaseBillingStatus,
  CaseWorkflowStep,
  ConsultationNoteDraftStatus,
  LEGAL_NOTE_KIND,
  WP171_AUDIT_ACTION,
} from '../consultation-note.constants';
import { ConsultationNoteContentHashService } from './consultation-note-content-hash.service';
import { ConsultationNoteSignatureReadinessService } from './consultation-note-signature-readiness.service';
import { SigningClinicianLicenceService } from './signing-clinician-licence.service';
import {
  ensurePendingHandoffInTransaction,
  findHandoffForCaseInTransaction,
  syncCaseEligibilityReferenceInTransaction,
} from '../../rcm-pipeline/rcm-pipeline-handoff.persistence';

type SignResult = {
  noteId: string;
  status: string;
  signedAt: string;
  signedById: string;
  signerLicenceId: string;
  contentHash: string;
  caseId: string;
  workflowStep: string;
  billingStatus: string;
  alreadySigned: boolean;
  rcmHandoff: {
    id: string;
    status: string;
    eventId: string;
    idempotencyKey: string;
    created: boolean;
  };
};

@Injectable()
export class ConsultationNoteSigningService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly contentHash: ConsultationNoteContentHashService,
    private readonly readiness: ConsultationNoteSignatureReadinessService,
    private readonly clinicianLicence: SigningClinicianLicenceService,
  ) {}

  async getSignatureReadiness(
    tenantId: string,
    noteId: string,
    actor: AuthenticatedAccount,
  ) {
    const clinicianId = this.resolveClinicianId(actor);
    const note = await this.requireLegalNote(tenantId, noteId);
    const encounter = await this.requireEncounter(tenantId, note.encounterId);
    const orders = await this.loadServiceOrders(tenantId, noteId);
    return this.readiness.evaluate(tenantId, clinicianId, note, encounter, orders);
  }

  async signConsultationNote(
    tenantId: string,
    noteId: string,
    actor: AuthenticatedAccount,
  ): Promise<SignResult> {
    const clinicianId = this.resolveClinicianId(actor);

    return this.prisma.$transaction(async (tx) => {
      const note = await tx.consultationNote.findFirst({
        where: { id: noteId, tenantId, deletedAt: null },
        include: { sections: { where: { deletedAt: null } } },
      });
      if (!note) {
        throw new NotFoundException(`Consultation note ${noteId} not found.`);
      }
      if (note.noteKind !== LEGAL_NOTE_KIND) {
        throw new BadRequestException('Note is not a legal consultation note.');
      }

      if (note.status === ConsultationNoteStatus.SIGNED || note.signedAt || note.contentHash) {
        const linkedCase = note.caseId
          ? await tx.case.findFirst({ where: { id: note.caseId, deletedAt: null } })
          : null;
        const handoff = note.caseId
          ? await findHandoffForCaseInTransaction(tx, tenantId, note.caseId)
          : null;
        return this.buildExistingSignedResult(note, linkedCase, handoff);
      }

      const encounter = await tx.encounter.findFirst({
        where: { id: note.encounterId, tenantId, deletedAt: null },
      });
      if (!encounter) {
        throw new NotFoundException(`Encounter ${note.encounterId} not found.`);
      }

      const orders = await tx.serviceOrder.findMany({
        where: { tenantId, noteId, deletedAt: null },
        include: { cptCode: true },
        orderBy: { id: 'asc' },
      });

      const readiness = await this.readiness.evaluate(
        tenantId,
        clinicianId,
        note,
        encounter,
        orders,
      );
      if (!readiness.ready) {
        throw new BadRequestException(readiness.blockingReasons.join(' '));
      }

      const signerLicenceId = await this.clinicianLicence.resolveForSigning(
        tenantId,
        clinicianId,
        encounter.clinicianId,
      );

      const sectionNarratives = this.readiness.sectionNarratives(note);
      const canonicalOrders = orders
        .filter((order) => order.performedAt != null)
        .map((order) => ({
          id: order.id,
          code: order.code,
          startedAt: order.startedAt?.toISOString() ?? null,
          endedAt: order.endedAt?.toISOString() ?? null,
          measuredMinutes: order.measuredMinutes,
          units: order.units,
        }));

      const contentHash = this.contentHash.hashNoteContent({
        noteId: note.id,
        tenantId: note.tenantId,
        visitId: note.visitId,
        encounterId: note.encounterId,
        noteKind: note.noteKind,
        sectionNarratives,
        serviceOrders: canonicalOrders,
      });

      const signedAt = new Date();
      const caseRow = await this.ensureCaseForSignedNote(tx, {
        tenantId,
        note,
        encounter,
        clinicianId,
        performedOrderCount: canonicalOrders.length,
      });

      const updated = await tx.consultationNote.update({
        where: { id: note.id },
        data: {
          status: ConsultationNoteStatus.SIGNED,
          signedAt,
          signedById: clinicianId,
          signerLicenceId,
          contentHash: Buffer.from(contentHash),
          caseId: caseRow.id,
          updatedBy: clinicianId,
        },
      });

      if (!encounter.caseId) {
        await tx.encounter.update({
          where: { id: encounter.id },
          data: { caseId: caseRow.id, updatedBy: clinicianId },
        });
      }

      await this.appendAuditEvent(tx, {
        tenantId,
        caseId: caseRow.id,
        actor: clinicianId,
        noteId: updated.id,
        signedAt: signedAt.toISOString(),
        contentHashHex: Buffer.from(contentHash).toString('hex'),
        signerLicenceId,
      });

      await syncCaseEligibilityReferenceInTransaction(tx, {
        tenantId,
        caseId: caseRow.id,
        visitId: note.visitId,
        actorId: clinicianId,
      });

      const handoff = await ensurePendingHandoffInTransaction(tx, {
        tenantId,
        caseId: caseRow.id,
        consultationNoteId: updated.id,
        actorId: clinicianId,
      });

      return {
        noteId: updated.id,
        status: ConsultationNoteStatus.SIGNED,
        signedAt: signedAt.toISOString(),
        signedById: clinicianId,
        signerLicenceId,
        contentHash: Buffer.from(contentHash).toString('hex'),
        caseId: caseRow.id,
        workflowStep: caseRow.workflowStep,
        billingStatus: caseRow.billingStatus,
        alreadySigned: false,
        rcmHandoff: {
          id: handoff.id,
          status: handoff.status,
          eventId: handoff.eventId,
          idempotencyKey: handoff.idempotencyKey,
          created: handoff.created,
        },
      };
    });
  }

  private async ensureCaseForSignedNote(
    tx: Prisma.TransactionClient,
    input: {
      tenantId: string;
      note: { id: string; visitId: string; encounterId: string };
      encounter: { patientId: string | null; coverageId: string | null };
      clinicianId: string;
      performedOrderCount: number;
    },
  ) {
    const existing = await tx.case.findFirst({
      where: {
        tenantId: input.tenantId,
        consultationNoteId: input.note.id,
        deletedAt: null,
      },
    });
    if (existing) {
      return this.transitionBillingIfNeeded(tx, existing, input.clinicianId);
    }

    const visit = await tx.visit.findFirst({
      where: { id: input.note.visitId, tenantId: input.tenantId, deletedAt: null },
      include: { coverage: true },
    });
    if (!visit?.coverageId || !visit.patientId) {
      throw new BadRequestException(
        'Visit coverage and patient are required before signing can create a Case.',
      );
    }
    const payerId = visit.coverage?.payerId;
    if (!payerId) {
      throw new BadRequestException('Visit coverage payer is required to create a Case.');
    }

    const hasPerformedOrders = input.performedOrderCount > 0;
    const caseRef = `CN-${input.note.id.replace(/-/g, '').slice(0, 12).toUpperCase()}`;

    try {
      const created = await tx.case.create({
        data: {
          tenantId: input.tenantId,
          caseRef,
          payerId,
          coverageId: visit.coverageId,
          visitId: input.note.visitId,
          patientId: visit.patientId,
          encounterId: input.note.encounterId,
          consultationNoteId: input.note.id,
          serviceSummary: 'Signed legal consultation note',
          workflowStep: CaseWorkflowStep.READY_FOR_ELIGIBILITY,
          riskLevel: 'LOW',
          readinessScore: 0,
          agentDecision: 'PENDING',
          agentExplanation: 'Case created at legal consultation note signature (WP-171).',
          slaMinutesRemaining: 1440,
          status: CaseStatus.Pending,
          billingStatus: hasPerformedOrders
            ? CaseBillingStatus.SERVICE_DELIVERED
            : CaseBillingStatus.NOT_STARTED,
          createdBy: input.clinicianId,
          updatedBy: input.clinicianId,
        },
      });
      if (!hasPerformedOrders) {
        return created;
      }
      return tx.case.update({
        where: { id: created.id },
        data: {
          billingStatus: CaseBillingStatus.CLAIM_READY,
          updatedBy: input.clinicianId,
        },
      });
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError
        && err.code === 'P2002'
      ) {
        const raced = await tx.case.findFirst({
          where: {
            tenantId: input.tenantId,
            consultationNoteId: input.note.id,
            deletedAt: null,
          },
        });
        if (raced) {
          return this.transitionBillingIfNeeded(tx, raced, input.clinicianId);
        }
      }
      throw err;
    }
  }

  private async transitionBillingIfNeeded(
    tx: Prisma.TransactionClient,
    existing: { id: string; billingStatus: string; workflowStep: string },
    clinicianId: string,
  ) {
    if (existing.billingStatus === CaseBillingStatus.CLAIM_READY) {
      return existing;
    }
    if (existing.billingStatus !== CaseBillingStatus.SERVICE_DELIVERED) {
      return existing;
    }
    return tx.case.update({
      where: { id: existing.id },
      data: {
        billingStatus: CaseBillingStatus.CLAIM_READY,
        workflowStep: CaseWorkflowStep.READY_FOR_ELIGIBILITY,
        updatedBy: clinicianId,
      },
    });
  }

  private async appendAuditEvent(
    tx: Prisma.TransactionClient,
    input: {
      tenantId: string;
      caseId: string;
      actor: string;
      noteId: string;
      signedAt: string;
      contentHashHex: string;
      signerLicenceId: string;
    },
  ) {
    const prev = await tx.auditEvent.findFirst({
      where: { tenantId: input.tenantId },
      orderBy: [{ sequence: 'desc' }, { createdAt: 'desc' }],
    });
    const sequence = (prev?.sequence ?? 0) + 1;
    const prevHash = prev?.contentHash ?? null;
    const detail = JSON.stringify({
      noteId: input.noteId,
      signedAt: input.signedAt,
      contentHash: input.contentHashHex,
      signerLicenceId: input.signerLicenceId,
      caseId: input.caseId,
    });
    const payload = `${input.tenantId}|${sequence}|${WP171_AUDIT_ACTION}|${input.actor}|${detail}|${prevHash ?? ''}`;
    const contentHash = createHash('sha256').update(payload).digest('hex');

    await tx.auditEvent.create({
      data: {
        tenantId: input.tenantId,
        caseId: input.caseId,
        action: WP171_AUDIT_ACTION,
        actor: input.actor,
        detail,
        sequence,
        contentHash,
        prevHash,
      },
    });
  }

  private buildExistingSignedResult(
    note: {
      id: string;
      signedAt: Date | null;
      signedById: string | null;
      signerLicenceId: string | null;
      contentHash: Uint8Array | Buffer | null;
      caseId: string | null;
      status: string;
    },
    linkedCase: { workflowStep: string; billingStatus: string } | null,
    handoff: {
      id: string;
      status: string;
      eventId: string;
      idempotencyKey: string;
      created: boolean;
    } | null,
  ): SignResult {
    if (!note.signedAt || !note.signedById || !note.signerLicenceId || !note.contentHash || !note.caseId) {
      throw new ConflictException('Consultation note is in an inconsistent signed state.');
    }
    if (!handoff) {
      throw new ConflictException(
        'Signed consultation note is missing durable RCM pipeline handoff record.',
      );
    }
    return {
      noteId: note.id,
      status: note.status,
      signedAt: note.signedAt.toISOString(),
      signedById: note.signedById,
      signerLicenceId: note.signerLicenceId,
      contentHash: Buffer.from(note.contentHash).toString('hex'),
      caseId: note.caseId,
      workflowStep: linkedCase?.workflowStep ?? CaseWorkflowStep.READY_FOR_ELIGIBILITY,
      billingStatus: linkedCase?.billingStatus ?? CaseBillingStatus.NOT_STARTED,
      alreadySigned: true,
      rcmHandoff: {
        id: handoff.id,
        status: handoff.status,
        eventId: handoff.eventId,
        idempotencyKey: handoff.idempotencyKey,
        created: handoff.created,
      },
    };
  }

  private async requireLegalNote(tenantId: string, noteId: string) {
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

  private loadServiceOrders(tenantId: string, noteId: string) {
    return this.prisma.serviceOrder.findMany({
      where: { tenantId, noteId, deletedAt: null },
      include: { cptCode: true },
      orderBy: { id: 'asc' },
    });
  }

  private resolveClinicianId(actor: AuthenticatedAccount): string {
    const candidate = (actor.id ?? '').trim();
    if (!isUuid(candidate)) {
      throw new BadRequestException('A valid authenticated clinician id is required.');
    }
    return candidate;
  }
}
