import {

  BadRequestException,

  ForbiddenException,

  Injectable,

  Logger,

  NotFoundException,

} from '@nestjs/common';

import { Prisma, QueryStatus } from '@prisma/client';

import { CaseReadyForRcmPayload, makeDomainEvent } from '../../common/contracts/domain-events';

import { isUuid } from '../../common/tenancy/tenant-context';

import { PrismaService } from '../../infrastructure/prisma/prisma.service';

import { ConsultationNoteStatus } from '../ambient-listening/ambient-listening.enums';

import {

  CaseWorkflowStep,

  LEGAL_NOTE_KIND,

} from '../clinical-documentation/consultation-note.constants';

import { DocumentationQueryBlockerService } from '../clinical-documentation/services/documentation-query-blocker.service';

import {

  appendWp31AuditEvent,

  syncCaseEligibilityReferenceInTransaction,

} from './rcm-pipeline-handoff.persistence';

import {

  RcmPipelineHandoffStatus,

  WP31_AUDIT_ACTION,

  WP31_DOMAIN_EVENT,

  WP31_EVENT_SCHEMA_VERSION,

  wp31IdempotencyKey,

} from './rcm-pipeline.constants';

import { RcmPipelineDispatchService } from './services/rcm-pipeline-dispatch.service';



export type RcmPipelineHandoffView = {

  id: string;

  tenantId: string;

  caseId: string;

  consultationNoteId: string;

  idempotencyKey: string;

  status: string;

  eventId: string;

  executionArn: string | null;

  attempts: number;

  dispatchedAt: string | null;

  lastError: string | null;

  created: boolean;

};



type HandoffContext = {

  tenantId: string;

  caseId: string;

  consultationNoteId: string;

  visitId: string;

  encounterId: string;

  workflowStep: string;

  signedAt: Date;

  contentHashHex: string;

  actorId: string;

  documentationQueries: { id: string; reason: string; status: QueryStatus }[];

};



@Injectable()

export class RcmPipelineHandoffService {

  private readonly logger = new Logger(RcmPipelineHandoffService.name);



  constructor(

    private readonly prisma: PrismaService,

    private readonly documentationBlocker: DocumentationQueryBlockerService,

    private readonly dispatch: RcmPipelineDispatchService,

  ) {}



  /**

   * Post-commit dispatch only. Durable PENDING handoff must already exist from

   * the WP-171 signing transaction.

   */

  async dispatchAfterSign(input: {

    tenantId: string;

    caseId: string;

    consultationNoteId: string;

    actorId: string;

  }): Promise<RcmPipelineHandoffView> {

    const handoff = await this.prisma.rcmPipelineHandoff.findFirst({

      where: { tenantId: input.tenantId, caseId: input.caseId },

    });

    if (!handoff) {

      throw new NotFoundException(

        `RCM pipeline handoff for case ${input.caseId} not found. Signing transaction should have created it.`,

      );

    }



    if (handoff.status === RcmPipelineHandoffStatus.DISPATCHED) {

      return this.serialize(handoff, false);

    }



    const context = await this.loadAndValidateContext(input);

    const blockers = this.documentationBlocker.assertNoOpenDocumentationQueries(

      context.documentationQueries,

    );

    if (blockers.length > 0) {

      return this.recordDocumentationBlocked(context, handoff, blockers[0]!);

    }



    if (handoff.status === RcmPipelineHandoffStatus.BLOCKED_DOCUMENTATION) {

      const reopened = await this.prisma.$transaction(async (tx) =>

        tx.rcmPipelineHandoff.update({

          where: { id: handoff.id },

          data: {

            status: RcmPipelineHandoffStatus.PENDING,

            lastError: null,

            lastErrorAt: null,

          },

        }),

      );

      const dispatched = await this.tryDispatch(reopened, context);

      return this.serialize(dispatched, false);

    }



    const dispatched = await this.tryDispatch(handoff, context);

    return this.serialize(dispatched, false);

  }



  async retryHandoff(input: {

    tenantId: string;

    caseId: string;

    actorId: string;

  }): Promise<RcmPipelineHandoffView> {

    const handoff = await this.prisma.rcmPipelineHandoff.findFirst({

      where: { tenantId: input.tenantId, caseId: input.caseId },

    });

    if (!handoff) {

      throw new NotFoundException(`RCM pipeline handoff for case ${input.caseId} not found.`);

    }

    return this.dispatchAfterSign({

      tenantId: input.tenantId,

      caseId: input.caseId,

      consultationNoteId: handoff.consultationNoteId,

      actorId: input.actorId,

    });

  }



  /** @deprecated use dispatchAfterSign — kept for tests calling attemptHandoff */

  async attemptHandoff(input: {

    tenantId: string;

    caseId: string;

    consultationNoteId: string;

    actorId: string;

  }): Promise<RcmPipelineHandoffView> {

    return this.dispatchAfterSign(input);

  }



  private async loadAndValidateContext(input: {

    tenantId: string;

    caseId: string;

    consultationNoteId: string;

    actorId: string;

  }): Promise<HandoffContext> {

    if (!isUuid(input.tenantId) || !isUuid(input.caseId) || !isUuid(input.consultationNoteId)) {

      throw new BadRequestException('tenantId, caseId, and consultationNoteId must be UUIDs.');

    }



    const note = await this.prisma.consultationNote.findFirst({

      where: {

        id: input.consultationNoteId,

        tenantId: input.tenantId,

        deletedAt: null,

      },

    });

    if (!note) {

      throw new NotFoundException(`Consultation note ${input.consultationNoteId} not found.`);

    }

    if (note.noteKind !== LEGAL_NOTE_KIND) {

      throw new BadRequestException('RCM handoff requires a legal CONSULTATION note.');

    }

    if (note.status !== ConsultationNoteStatus.SIGNED || !note.signedAt || !note.contentHash) {

      throw new BadRequestException('RCM handoff requires a fully signed consultation note.');

    }



    const caseRow = await this.prisma.case.findFirst({

      where: { id: input.caseId, tenantId: input.tenantId, deletedAt: null },

      include: {

        documentationQueries: { where: { deletedAt: null } },

        visit: true,

      },

    });

    if (!caseRow) {

      throw new NotFoundException(`Case ${input.caseId} not found.`);

    }

    if (caseRow.consultationNoteId !== note.id) {

      throw new BadRequestException('Case.consultationNoteId does not match signed note.');

    }

    if (caseRow.workflowStep !== CaseWorkflowStep.READY_FOR_ELIGIBILITY) {

      throw new BadRequestException(

        `Case workflowStep must be ${CaseWorkflowStep.READY_FOR_ELIGIBILITY}.`,

      );

    }

    if (note.caseId && note.caseId !== caseRow.id) {

      throw new BadRequestException('Signed note caseId does not match Case.');

    }



    await this.prisma.$transaction(async (tx) => {

      await syncCaseEligibilityReferenceInTransaction(tx, {

        tenantId: input.tenantId,

        caseId: caseRow.id,

        visitId: note.visitId,

        actorId: input.actorId,

      });

    });



    return {

      tenantId: input.tenantId,

      caseId: caseRow.id,

      consultationNoteId: note.id,

      visitId: note.visitId,

      encounterId: note.encounterId,

      workflowStep: caseRow.workflowStep,

      signedAt: note.signedAt,

      contentHashHex: Buffer.from(note.contentHash).toString('hex'),

      actorId: input.actorId,

      documentationQueries: caseRow.documentationQueries,

    };

  }



  private async recordDocumentationBlocked(

    context: HandoffContext,

    handoff: { id: string },

    blockerMessage: string,

  ): Promise<RcmPipelineHandoffView> {

    const updated = await this.prisma.$transaction(async (tx) => {

      const row = await tx.rcmPipelineHandoff.update({

        where: { id: handoff.id },

        data: {

          status: RcmPipelineHandoffStatus.BLOCKED_DOCUMENTATION,

          lastError: blockerMessage,

          lastErrorAt: new Date(),

        },

      });



      await appendWp31AuditEvent(tx, {

        tenantId: context.tenantId,

        caseId: context.caseId,

        actor: context.actorId,

        action: WP31_AUDIT_ACTION.BLOCKED_DOCUMENTATION,

        detail: {

          consultationNoteId: context.consultationNoteId,

          idempotencyKey: wp31IdempotencyKey(context.tenantId, context.caseId),

          blockerMessage,

        },

      });



      return row;

    });



    return this.serialize(updated, false);

  }



  private async tryDispatch(

    handoff: {

      id: string;

      tenantId: string;

      caseId: string;

      consultationNoteId: string;

      eventId: string;

      status: string;

      attempts: number;

    },

    context: HandoffContext,

  ) {

    const payload: CaseReadyForRcmPayload = {

      schemaVersion: WP31_EVENT_SCHEMA_VERSION,

      caseId: context.caseId,

      consultationNoteId: context.consultationNoteId,

      visitId: context.visitId,

      encounterId: context.encounterId,

      workflowStep: context.workflowStep,

      signedAt: context.signedAt.toISOString(),

      contentHashHex: context.contentHashHex,

    };



    const envelope = makeDomainEvent(WP31_DOMAIN_EVENT, context.tenantId, payload, {

      eventId: handoff.eventId,

    });



    const result = await this.dispatch.dispatch({

      eventId: handoff.eventId,

      tenantId: context.tenantId,

      payload,

    });



    const now = new Date();

    const nextAttempts = handoff.attempts + 1;



    if (result.accepted) {

      return this.prisma.$transaction(async (tx) => {

        const updated = await tx.rcmPipelineHandoff.update({

          where: { id: handoff.id },

          data: {

            status: RcmPipelineHandoffStatus.DISPATCHED,

            attempts: nextAttempts,

            dispatchedAt: now,

            lastError: null,

            lastErrorAt: null,

          },

        });

        await appendWp31AuditEvent(tx, {

          tenantId: context.tenantId,

          caseId: context.caseId,

          actor: context.actorId,

          action: WP31_AUDIT_ACTION.DISPATCHED,

          detail: {

            consultationNoteId: context.consultationNoteId,

            eventId: handoff.eventId,

            domainEvent: envelope.name,

            detailType: result.detailType,

          },

        });

        return updated;

      });

    }



    const lastError = result.stub

      ? 'event_bus_unconfigured'

      : 'eventbridge_dispatch_failed';



    this.logger.warn(

      `WP-31 dispatch deferred case=${context.caseId} reason=${lastError}`,

    );



    return this.prisma.$transaction(async (tx) => {

      const updated = await tx.rcmPipelineHandoff.update({

        where: { id: handoff.id },

        data: {

          status: RcmPipelineHandoffStatus.DISPATCH_FAILED,

          attempts: nextAttempts,

          lastError,

          lastErrorAt: now,

        },

      });

      await appendWp31AuditEvent(tx, {

        tenantId: context.tenantId,

        caseId: context.caseId,

        actor: context.actorId,

        action: WP31_AUDIT_ACTION.DISPATCH_FAILED,

        detail: {

          consultationNoteId: context.consultationNoteId,

          eventId: handoff.eventId,

          lastError,

        },

      });

      return updated;

    });

  }



  private serialize(

    handoff: {

      id: string;

      tenantId: string;

      caseId: string;

      consultationNoteId: string;

      idempotencyKey: string;

      status: string;

      eventId: string;

      executionArn: string | null;

      attempts: number;

      dispatchedAt: Date | null;

      lastError: string | null;

    },

    created: boolean,

  ): RcmPipelineHandoffView {

    return {

      id: handoff.id,

      tenantId: handoff.tenantId,

      caseId: handoff.caseId,

      consultationNoteId: handoff.consultationNoteId,

      idempotencyKey: handoff.idempotencyKey,

      status: handoff.status,

      eventId: handoff.eventId,

      executionArn: handoff.executionArn,

      attempts: handoff.attempts,

      dispatchedAt: handoff.dispatchedAt?.toISOString() ?? null,

      lastError: handoff.lastError,

      created,

    };

  }

}
