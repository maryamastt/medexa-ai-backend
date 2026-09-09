import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import {
  Prisma,
  ClaimSubmissionStatus,
  PreAuthDecision,
  ResubmissionStatus,
  ResubmissionType,
  EclaimTransactionType,
} from '@prisma/client';
import { PrismaService } from '../../infrastructure/database/prisma.service';
import {
  AppealAuthor,
  AppealStatus,
  PaymentStatus,
  VALID_APPEAL_TRANSITIONS,
} from './denials.enums';
import {
  categoryForCode,
  denialFePayload,
  DenialFePayload,
  resolveResubmissionType,
} from './denials.helpers';
import { isUuid, tenantAls, uuidFromSeed } from '../../common/tenancy/tenant-context';
import { SubmitAppealDto } from './dto/submit-appeal.dto';
import { ClaimAssemblyService } from '../claim-submission/services/claim-assembly.service';
import {
  fmtDhpoDateTime,
  renderClaimSubmissionXml,
  submissionFieldsFromCase,
} from '../claim-submission/services/claim-submission-xml.service';
import {
  ClaimSigningService,
  signClaimSubmissionXml,
} from '../claim-submission/services/claim-signing.service';
import { uploadTransaction } from '../claim-submission/services/edch-transport';

const denialListInclude = {
  case: { include: { patient: true } },
  payer: true,
  appeals: { orderBy: { createdAt: 'asc' as const } },
} as const;

/** PrismaService wraps the client; resolve raw PrismaClient for queries. */
type DenialAppealRow = {
  id: string;
  denialCaseId?: string;
  status?: string;
  draftedBy?: unknown;
  evidence?: unknown;
  regulatoryCitation?: unknown;
  urgencyScore?: unknown;
  valueScore?: unknown;
  winnabilityScore?: unknown;
  priorityScore?: unknown;
  submittedAt?: unknown;
  outcomeAt?: unknown;
  recoveredAed?: unknown;
  createdAt?: unknown;
};

type DenialRow = {
  id: string;
  claimId: string;
  denialCodeId: string;
  amountAed: Prisma.Decimal | number;
  status: string;
  createdAt: Date;
  updatedAt: Date;
  appeals?: DenialAppealRow[];
  case?: { status?: string; patient?: { mrn?: string } };
  payer?: { name?: string | null; payerCode?: string | null };
  [key: string]: unknown;
};

@Injectable()
export class DenialsService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly assembly?: ClaimAssemblyService,
    @Optional() private readonly signingService?: ClaimSigningService,
  ) {}

  /** Underlying PrismaClient (throws if DB disabled). */
  private client(): any {
    return (this.prisma as any).raw;
  }

  private async resolvePayerDbId(tx: any, payerIdOrCode: string): Promise<string> {
    if (isUuid(payerIdOrCode)) {
      const byId = await tx.payer.findFirst({ where: { id: payerIdOrCode } });
      if (byId) return byId.id as string;
    }
    const payer = await tx.payer.upsert({
      where: { payerCode: payerIdOrCode },
      create: {
        id: uuidFromSeed(`payer:${payerIdOrCode}`),
        payerCode: payerIdOrCode,
        name: payerIdOrCode,
      },
      update: {},
    });
    return payer.id;
  }

  private async ensureDenialCode(tx: any, code: string): Promise<void> {
    if (!code) return;
    await tx.denialCode.upsert({
      where: { code },
      create: { code, description: code, family: 'CODE' },
      update: {},
    });
  }

  status() {
    return {
      module: 'denials',
      status: 'active',
      message: 'Denial & Appeal agent service ready.',
    };
  }

  async list(tenantId?: string, limit = 200) {
    const where: Record<string, unknown> = {
      deletedAt: null,
      ...(tenantId ? { tenantId } : {}),
    };
    const rows = await this.client().denialCase.findMany({
      where,
      include: denialListInclude,
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
    return rows.map((d: DenialRow) => this.serializeDenial(d));
  }

  async getById(id: string): Promise<DenialRow> {
    const denial = await this.client().denialCase.findFirst({
      where: { id, deletedAt: null },
      include: denialListInclude,
    });
    if (!denial) {
      throw new NotFoundException('Not found.');
    }
    return denial;
  }

  async listHicalReports(tenantId?: string) {
    const where: Record<string, unknown> = {
      deletedAt: null,
      ...(tenantId ? { tenantId } : {}),
    };
    const reports = await this.client().hicalReport.findMany({
      where,
      include: { denialCase: true, recoveryCase: true },
      orderBy: { createdAt: 'desc' },
    });
    return reports.map((r: any) => ({
      id: r.id,
      fwaType: r.status === 'Draft' ? 'Suspected FWA' : 'Confirmed FWA',
      identifiedAt: r.createdAt.toISOString(),
      investigationStatus: r.status,
      outcome: r.status === 'Closed' ? 'Resolved' : 'Pending',
      reportRef: r.reportRef
    }));
  }

  /**
   * Materialize DenialCase + draft Appeal from a recon variance.
   * Pass tenantId when RLS is enabled (recon handoff always has it).
   */
  async createDenialFromVariance(
    varianceId: string,
    tenantId?: string,
    tx?: unknown,
  ) {
    const work = async (client: any) => {
      const variance = await client.variance.findUnique({
        where: { id: varianceId },
        include: {
          reconciliation: true,
        },
      });
      if (!variance) {
        throw new NotFoundException(`Variance ${varianceId} not found`);
      }
      if (!variance.reconciliation) {
        throw new BadRequestException('Variance has no reconciliation');
      }

      if (variance.appealId && isUuid(String(variance.appealId))) {
        const existing = await client.denialCase.findFirst({
          where: { appeals: { some: { id: variance.appealId } } },
          include: denialListInclude,
        });
        if (existing) return existing;
      }

      const existingByClaim = await client.denialCase.findFirst({
        where: {
          tenantId: variance.tenantId,
          claimId: variance.reconciliation.claimId,
          deletedAt: null,
        },
        include: denialListInclude,
        orderBy: { createdAt: 'desc' },
      });
      if (existingByClaim) {
        const linkedAppealId = existingByClaim.appeals?.[0]?.id;
        await client.variance.update({
          where: { id: variance.id },
          data: {
            routedToAppeal: true,
            // Never write ephemeral denial/echo ids into appeal_id (FK to appeal).
            ...(linkedAppealId ? { appealId: linkedAppealId } : {}),
          },
        });
        return existingByClaim;
      }

      const denialCode = variance.denialCodeId || 'PRCE-002';
      await this.ensureDenialCode(client, denialCode);
      const payerDbId = await this.resolvePayerDbId(client, variance.reconciliation.payerId);
      const rootCause = categoryForCode(denialCode);
      const deadlineAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);

      const denial = await client.denialCase.create({
        data: {
          tenantId: variance.tenantId,
          caseId: variance.reconciliation.caseId,
          claimId: variance.reconciliation.claimId,
          payerId: payerDbId,
          denialCodeId: denialCode,
          rootCause,
          amountAed: variance.amountAed,
          deadlineAt,
          winnability: new Prisma.Decimal('55.00'),
          status: AppealStatus.DRAFT,
        },
      });

      const appeal = await client.appeal.create({
        data: {
          tenantId: variance.tenantId,
          denialCaseId: denial.id,
          status: AppealStatus.DRAFT,
          draftedBy: AppealAuthor.AGENT,
          evidence: [],
          urgencyScore: new Prisma.Decimal('70.00'),
          valueScore: new Prisma.Decimal('50.00'),
          winnabilityScore: new Prisma.Decimal('55.00'),
          priorityScore: new Prisma.Decimal('60.00'),
        },
      });

      await client.variance.update({
        where: { id: variance.id },
        data: {
          routedToAppeal: true,
          appealId: appeal.id,
        },
      });

      return client.denialCase.findUniqueOrThrow({
        where: { id: denial.id },
        include: denialListInclude,
      });
    };

    if (tx) return work(tx);
    const als = tenantAls.getStore();
    if (als?.tx) return work(als.tx);
    if (tenantId && isUuid(tenantId) && als?.tenantId) {
      return work(this.prisma.db);
    }
    if (tenantId && isUuid(tenantId)) {
      return this.prisma.runWithTenant({ tenantId }, async () => work(this.prisma.db));
    }
    return this.client().$transaction(work);
  }

  /**
   * WP-94/95: enforce transitions + hash-chained DenialCaseHistory.
   */
  async transitionState(params: {
    denialCaseId: string;
    newStatus: string;
    actorId?: string | null;
    actorName?: string | null;
    reason?: string | null;
  }) {
    const { denialCaseId, newStatus, actorId, actorName, reason } = params;

    const refreshed = await this.client().$transaction(async (tx: any) => {
      const denial = await tx.denialCase.findFirst({
        where: { id: denialCaseId, deletedAt: null },
        include: { appeals: { orderBy: { createdAt: 'asc' } } },
      });
      if (!denial) {
        throw new NotFoundException('Not found.');
      }

      const currentStatus = denial.status;
      const allowed = VALID_APPEAL_TRANSITIONS[currentStatus] || [];
      const escalateOk =
        newStatus === AppealStatus.ESCALATED &&
        currentStatus !== AppealStatus.CLOSED;

      if (!escalateOk && !allowed.includes(newStatus)) {
        throw new BadRequestException(
          `INVALID_STATE_TRANSITION: Cannot transition from ${currentStatus} to ${newStatus}`,
        );
      }

      const payload = { reason: reason ?? null };
      const eventStr = JSON.stringify({
        from: currentStatus,
        to: newStatus,
        reason: reason ?? null,
      });
      const eventHash = createHash('sha256').update(eventStr).digest();

      const lastEvent = await tx.denialCaseHistory.findFirst({
        where: { denialCaseId: denial.id },
        orderBy: { actionTimestamp: 'desc' },
      });

      await tx.denialCaseHistory.create({
        data: {
          tenantId: denial.tenantId,
          denialCaseId: denial.id,
          eventType: 'STATUS_CHANGE',
          fromStatus: currentStatus,
          toStatus: newStatus,
          actorId: actorId || null,
          actorName: actorName || null,
          reason: reason || null,
          payload,
          actionTimestamp: new Date(),
          previousHash: lastEvent?.eventHash ?? null,
          eventHash,
        },
      });

      const updated = await tx.denialCase.update({
        where: { id: denial.id },
        data: {
          status: newStatus,
          appealStatusUpdatedAt: new Date(),
        },
        include: denialListInclude,
      });

      const appeal = denial.appeals[0];
      if (appeal) {
        await tx.appeal.update({
          where: { id: appeal.id },
          data: { status: newStatus },
        });
      }

      return tx.denialCase.findUniqueOrThrow({
        where: { id: updated.id },
        include: denialListInclude,
      });
    });

    return refreshed;
  }

  /**
   * Mark denial/appeal Won|Lost and close linked variance when possible.
   * Resolve denial and close linked variance when appeal outcome is recorded.
   */
  async resolveDenial(params: {
    denialId: string;
    outcome: 'won' | 'lost';
    actorId?: string | null;
  }) {
    const { denialId, outcome } = params;
    if (outcome !== 'won' && outcome !== 'lost') {
      throw new BadRequestException(`Invalid outcome=${outcome}`);
    }

    return this.client().$transaction(async (tx: any) => {
      const denial = await tx.denialCase.findFirst({
        where: { id: denialId, deletedAt: null },
        include: denialListInclude,
      });
      if (!denial) {
        throw new NotFoundException('Not found.');
      }
      if (
        denial.status === AppealStatus.WON ||
        denial.status === AppealStatus.LOST
      ) {
        throw new BadRequestException(
          `Denial already terminal status=${denial.status}`,
        );
      }

      let appeal = denial.appeals[0];
      if (!appeal) {
        appeal = await tx.appeal.create({
          data: {
            tenantId: denial.tenantId,
            denialCaseId: denial.id,
            status: AppealStatus.DRAFT,
            draftedBy: AppealAuthor.HUMAN,
            evidence: [],
          },
        });
      }

      const now = new Date();
      const newStatus =
        outcome === 'won' ? AppealStatus.WON : AppealStatus.LOST;

      await tx.denialCase.update({
        where: { id: denial.id },
        data: { status: newStatus },
      });

      await tx.appeal.update({
        where: { id: appeal.id },
        data: {
          status: newStatus,
          outcomeAt: now,
          submittedAt: appeal.submittedAt ?? now,
          recoveredAed: outcome === 'won' ? denial.amountAed : undefined,
        },
      });

      let remittanceId: string | null = null;
      let varianceCaseStatus: string | null = null;

      const variance = await tx.variance.findFirst({
        where: { appealId: appeal.id },
        include: { reconciliation: true },
      });

      if (variance) {
        const remittance = await tx.remittance.findFirst({
          where: {
            tenantId: denial.tenantId,
            claimSubmission: { claimId: denial.claimId },
          },
          orderBy: { receivedAt: 'desc' },
        });

        if (remittance) {
          remittanceId = remittance.id;
          // Nest reconciliation.resolve_variance not implemented yet —
          // apply minimal variance close matching denial resolve outcomes.
          const updatedVar = await tx.variance.update({
            where: { id: variance.id },
            data: {
              status: outcome === 'won' ? 'RECOVERED' : 'WRITTEN_OFF',
              resolvedAed: outcome === 'won' ? denial.amountAed : null,
              resolvedAt: now,
            },
          });
          varianceCaseStatus = updatedVar.status;
        } else if (denial.caseId) {
          await tx.case.update({
            where: { id: denial.caseId },
            data: {
              paymentStatus:
                outcome === 'won'
                  ? PaymentStatus.PAID
                  : PaymentStatus.RECONCILED,
            },
          });
        }
      }

      const refreshed = await tx.denialCase.findUniqueOrThrow({
        where: { id: denial.id },
        include: denialListInclude,
      });

      const result = {
        denial_id: String(refreshed.id),
        denial_status: refreshed.status,
        appeal_status: refreshed.appeals[0]?.status ?? newStatus,
        claim_status: refreshed.case?.status ?? null,
        remittance_status: null as string | null,
        remittance_id: remittanceId,
        variance_case_status: varianceCaseStatus,
        fe_case: denialFePayload(refreshed),
        denial: this.serializeDenial(refreshed),
      };
      return result;
    });
  }

  serializeDenial(denial: DenialRow) {
    const appeals = (denial.appeals ?? []).map((a) => ({
      id: a.id,
      denial_case: a.denialCaseId,
      status: a.status,
      drafted_by: a.draftedBy,
      evidence: a.evidence,
      regulatory_citation: a.regulatoryCitation,
      urgency_score: a.urgencyScore,
      value_score: a.valueScore,
      winnability_score: a.winnabilityScore,
      priority_score: a.priorityScore,
      submitted_at: a.submittedAt,
      outcome_at: a.outcomeAt,
      recovered_aed: a.recoveredAed,
      created_at: a.createdAt,
    }));

    return {
      id: denial.id,
      tenant: denial.tenantId,
      case: denial.caseId,
      claim_id: denial.claimId,
      claim_number: denial.claimId,
      patient_name: denial.case?.patient?.mrn || '',
      payer: denial.payerId,
      payer_name: denial.payer?.name ?? null,
      denial_code: denial.denialCodeId,
      root_cause: denial.rootCause,
      category: denial.rootCause,
      evidence_template_id: denial.evidenceTemplateId,
      amount: denial.amountAed,
      amount_aed: denial.amountAed,
      value_at_stake: denial.valueAtStake,
      deadline_at: denial.deadlineAt,
      winnability: denial.winnability,
      winnability_score: denial.winnabilityScore,
      urgency_score: denial.urgencyScore,
      priority_rank: denial.priorityRank,
      appeal_draft: denial.appealDraft,
      status: denial.status,
      appeal_status_updated_at: denial.appealStatusUpdatedAt,
      eclaim_payload_id: denial.eclaimPayloadId,
      submitted_at: denial.submittedAt,
      transaction_reference: denial.transactionReference,
      outcome_status: denial.outcomeStatus,
      outcome_amount: denial.outcomeAmount,
      time_to_resolution: denial.timeToResolution,
      impact_roi: denial.impactRoi,
      decided_at: denial.decidedAt,
      fwa_flag: denial.fwaFlag,
      hical_reference: denial.hicalReference,
      hical_filed_at: denial.hicalFiledAt,
      appeals,
      fe_case: denialFePayload(denial) as DenialFePayload,
      created_at: denial.createdAt,
      updated_at: denial.updatedAt,
    };
  }

  /** Exported for tests / callers that need a stable UUID without importing crypto. */
  newId() {
    return randomUUID();
  }

  /**
   * Live lab / recon handoff — persist DenialCase + draft Appeal when variance path fails.
   * Returns denial case UUID for AppealsAgent.runPipeline.
   * Reuses an open runWithTenant transaction when already in ALS (no nested $transaction).
   */
  async ensureDenialFromHandoff(params: {
    tenantId: string;
    handoff: {
      claimId: string;
      caseId: string;
      payerId: string;
      amountAed: number;
      denialCode: string;
      denialReason: string;
      reasonCode: string;
      remittanceId: string;
    };
    varianceId?: string | null;
  }): Promise<string> {
    const { tenantId, handoff, varianceId } = params;

    if (varianceId && isUuid(varianceId)) {
      try {
        const denial = await this.createDenialFromVariance(varianceId, tenantId);
        return denial.id;
      } catch (err) {
        // Postgres aborts the interactive transaction on the first error — cannot
        // fall through to another write in the same runWithTenant/tx.
        if (tenantAls.getStore()?.tx) throw err;
        /* fall through to direct create only when not inside an open tx */
      }
    }

    if (!isUuid(tenantId) || !isUuid(handoff.caseId)) {
      throw new BadRequestException(
        'Cannot materialize denial — tenant and case must be UUIDs with Prisma enabled',
      );
    }

    const work = async (client: any) => {
      const existing = await client.denialCase.findFirst({
        where: { tenantId, caseId: handoff.caseId, deletedAt: null },
        orderBy: { createdAt: 'desc' },
      });
      if (existing) return existing.id as string;

      const byClaim = await client.denialCase.findFirst({
        where: { tenantId, claimId: handoff.claimId, deletedAt: null },
        orderBy: { createdAt: 'desc' },
      });
      if (byClaim) return byClaim.id as string;

      const denialCode = handoff.denialCode || 'PRCE-002';
      await this.ensureDenialCode(client, denialCode);
      const payerDbId = await this.resolvePayerDbId(client, handoff.payerId);
      const rootCause = categoryForCode(denialCode);
      const deadlineAt = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);

      const denial = await client.denialCase.create({
        data: {
          tenantId,
          caseId: handoff.caseId,
          claimId: handoff.claimId,
          payerId: payerDbId,
          denialCodeId: denialCode,
          rootCause,
          amountAed: handoff.amountAed,
          deadlineAt,
          winnability: new Prisma.Decimal('55.00'),
          status: AppealStatus.DRAFT,
        },
      });

      const appeal = await client.appeal.create({
        data: {
          tenantId,
          denialCaseId: denial.id,
          status: AppealStatus.DRAFT,
          draftedBy: AppealAuthor.AGENT,
          evidence: [],
        },
      });

      if (varianceId && isUuid(varianceId)) {
        await client.variance
          .update({
            where: { id: varianceId },
            data: { routedToAppeal: true, appealId: appeal.id },
          })
          .catch(() => undefined);
      }

      return denial.id as string;
    };

    const als = tenantAls.getStore();
    if (als?.tx) {
      return work(als.tx);
    }
    if (als?.tenantId && this.prisma.canPersist(tenantId)) {
      return work(this.prisma.db);
    }
    if (this.prisma.canPersist(tenantId)) {
      return this.prisma.runWithTenant({ tenantId }, () => work(this.prisma.db));
    }
    return work(this.client());
  }

  /**
   * Ingest denial from reconciliation agent output.actions.denialHandoff.
   * Assigns stable UUIDs; persists when tenant/case/payer are UUIDs and Prisma is up.
   */
  async ingestReconHandoff(input: {
    claimId: string;
    caseId: string;
    payerId: string;
    amountAed: number;
    denialCode: string;
    denialReason: string;
    reasonCode: string;
    remittanceId: string;
    tenantId: string;
    varianceId?: string;
    patientName?: string;
    payerName?: string;
  }) {
    const id = randomUUID();
    const display = input.claimId.startsWith('APL-')
      ? input.claimId
      : `APL-${input.claimId.replace(/^(CLM|clm)[-_]?/, '')}`;

    if (
      isUuid(input.tenantId) &&
      isUuid(input.caseId) &&
      input.varianceId &&
      isUuid(input.varianceId)
    ) {
      try {
        const created = await this.createDenialFromVariance(
          input.varianceId,
          input.tenantId,
        );
        const fe = denialFePayload(created);
        return {
          id: fe.id,
          denial_id: created.id,
          denial_number: fe.denial_number,
          claimId: created.claimId,
          patientName: (fe.patientName || input.patientName) ?? '—',
          payer: (fe.payer || input.payerName) ?? input.payerId,
          amountAed: fe.amountAed,
          denialCode: fe.denialCode,
          denialReason: fe.denialReason || input.denialReason,
          status: fe.status,
          filedAt: fe.filedAt,
          tenantId: input.tenantId,
          payerId: input.payerId,
          caseId: input.caseId,
          reasonCode: input.reasonCode,
          remittanceId: input.remittanceId,
        };
      } catch {
        /* fall through to echo record */
      }
    }

    return {
      id,
      denial_id: input.varianceId ?? id,
      denial_number: display,
      claimId: input.claimId,
      patientName: input.patientName ?? '—',
      payer: input.payerName ?? input.payerId,
      amountAed: input.amountAed,
      denialCode: input.denialCode,
      denialReason: input.denialReason,
      status: 'Pending',
      filedAt: new Date().toISOString(),
      tenantId: input.tenantId,
      payerId: input.payerId,
      caseId: input.caseId,
      reasonCode: input.reasonCode,
      remittanceId: input.remittanceId,
    };
  }

  /**
   * Compatibility for reconciliation's in-memory flagVariance path.
   * Prefer ingestReconHandoff / createDenialFromVariance.
   */
  async upsertDenial(input: {
    id: string;
    denial_id: string;
    denial_number: string;
    claimId: string;
    patientName: string;
    payer: string;
    amountAed: number;
    denialCode: string;
    denialReason: string;
    status: string;
    tenantId: string;
    payerId?: string;
    caseId?: string;
  }) {
    return this.ingestReconHandoff({
      claimId: input.claimId,
      caseId: input.caseId ?? '',
      payerId: input.payerId ?? '',
      amountAed: input.amountAed,
      denialCode: input.denialCode,
      denialReason: input.denialReason,
      reasonCode: 'GENUINE_UNDERPAYMENT',
      remittanceId: '',
      tenantId: input.tenantId,
      varianceId: isUuid(input.denial_id) ? input.denial_id : undefined,
      patientName: input.patientName,
      payerName: input.payer,
    });
  }

  /**
   * Render standalone eClaimLink Claim.Submission XML when no Case model row exists.
   */
  private renderStandaloneAppealXml(opts: {
    tenantLicense: string;
    receiverId: string;
    claimId: string;
    amountAed: Prisma.Decimal | number;
    resubmissionType: ResubmissionType;
    comment: string;
    attachmentS3Key?: string | null;
  }): string {
    const now = new Date();
    const dt = fmtDhpoDateTime(now);
    const amountStr = Number(opts.amountAed).toFixed(2);
    const escapedComment = opts.comment
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    return (
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<Claim.Submission xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ' +
      'xsi:noNamespaceSchemaLocation="ClaimSubmission_Medexa_Draft.xsd">' +
      '<Header>' +
      `<SenderID>${opts.tenantLicense}</SenderID>` +
      `<ReceiverID>${opts.receiverId}</ReceiverID>` +
      `<TransactionDate>${dt}</TransactionDate>` +
      '<RecordCount>1</RecordCount>' +
      '<DispositionFlag>PRODUCTION</DispositionFlag>' +
      '</Header>' +
      '<Claim>' +
      `<ID>${opts.claimId}</ID>` +
      `<PayerID>${opts.receiverId}</PayerID>` +
      `<ProviderID>${opts.tenantLicense}</ProviderID>` +
      `<Gross>${amountStr}</Gross>` +
      '<PatientShare>0.00</PatientShare>' +
      `<Net>${amountStr}</Net>` +
      '<Resubmission>' +
      `<Type>${opts.resubmissionType}</Type>` +
      `<Comment>${escapedComment}</Comment>` +
      (opts.attachmentS3Key ? `<Attachment>${opts.attachmentS3Key}</Attachment>` : '') +
      '</Resubmission>' +
      '</Claim>' +
      '</Claim.Submission>'
    );
  }

  /**
   * Append an immutable audit event to DenialCaseHistory with cryptographic SHA-256 hash chaining.
   */
  private async appendHistoryRecord(
    tx: any,
    params: {
      tenantId: string;
      denialCaseId: string;
      eventType: string;
      fromStatus?: string | null;
      toStatus?: string | null;
      actorId?: string | null;
      actorName?: string | null;
      reason?: string | null;
      payload?: any;
    },
  ) {
    const last = await tx.denialCaseHistory.findFirst({
      where: { denialCaseId: params.denialCaseId },
      orderBy: { actionTimestamp: 'desc' },
    });

    const previousHash = last?.eventHash ?? null;
    const now = new Date();
    const prevHashHex = previousHash ? Buffer.from(previousHash).toString('hex') : '';
    const hashInput = `${params.denialCaseId}:${params.eventType}:${params.toStatus}:${now.toISOString()}:${prevHashHex}`;
    const eventHash = createHash('sha256').update(hashInput).digest();

    return tx.denialCaseHistory.create({
      data: {
        tenantId: params.tenantId,
        denialCaseId: params.denialCaseId,
        eventType: params.eventType,
        fromStatus: params.fromStatus ?? null,
        toStatus: params.toStatus ?? null,
        actorId: params.actorId ?? null,
        actorName: params.actorName ?? 'system',
        actionTimestamp: now,
        reason: params.reason ?? null,
        payload: params.payload ?? {},
        previousHash: previousHash ? Buffer.from(previousHash) : null,
        eventHash: Buffer.from(eventHash),
        createdBy: params.actorName ?? 'system',
        updatedBy: params.actorName ?? 'system',
      },
    });
  }

  /**
   * WP-91 / WP-92: Official eClaimLink XML dispatch via DHPO/EDCH adapter with Resubmission.Type.
   * Signed and idempotent per LLD §12.J, §3.9.3, §8.4–8.7, and SOW WP-92.
   */
  async submitAppeal(
    denialCaseId: string,
    input?: SubmitAppealDto,
    actor = 'system',
    tenantId?: string,
  ): Promise<{
    transactionReference: string;
    eclaimPayloadId: string;
    resubmissionType: ResubmissionType;
    status: string;
    message: string;
    appeal: any;
    denial: any;
  }> {
    const denial = await this.client().denialCase.findFirst({
      where: {
        id: denialCaseId,
        ...(tenantId ? { tenantId } : {}),
        deletedAt: null,
      },
      include: {
        case: {
          include: {
            patient: true,
            tenant: true,
            payer: true,
            coverage: { include: { tpa: true } },
            linkedEncounters: true,
            diagnoses: true,
            serviceLines: { include: { observations: true } },
          },
        },
        payer: true,
        appeals: { orderBy: { createdAt: 'desc' as const } },
      },
    });

    if (!denial) {
      throw new NotFoundException(`DenialCase ${denialCaseId} not found.`);
    }

    let appeal = denial.appeals?.[0];
    if (!appeal) {
      appeal = await this.client().appeal.create({
        data: {
          tenantId: denial.tenantId,
          denialCaseId: denial.id,
          status: AppealStatus.DRAFT,
          draftedBy: AppealAuthor.HUMAN,
          evidence: [],
          appealDraft:
            denial.appealDraft || `Appeal for claim ${denial.claimId}.`,
        },
      });
    }

    // Check terminal statuses
    if (
      appeal.status === AppealStatus.WON ||
      appeal.status === AppealStatus.LOST
    ) {
      throw new BadRequestException(
        `Appeal is already in terminal status ${appeal.status}.`,
      );
    }

    // If already submitted and has transaction reference, return existing record (idempotency guard)
    if (
      (appeal.status === AppealStatus.SUBMITTED ||
        appeal.status === AppealStatus.PENDING) &&
      appeal.transactionReference
    ) {
      return {
        transactionReference: appeal.transactionReference,
        eclaimPayloadId: appeal.eclaimPayloadId || '',
        resubmissionType:
          (input?.resubmissionType as ResubmissionType) ||
          resolveResubmissionType(denial.rootCause, denial.denialCodeId),
        status: appeal.status,
        message: 'Appeal is already submitted to payer via DHPO/EDCH.',
        appeal,
        denial: this.serializeDenial(denial),
      };
    }

    // 1. Resolve Resubmission.Type per DHA eClaimLink regulations (Correction vs InternalComplaint)
    const resubmissionType: ResubmissionType =
      input?.resubmissionType ||
      resolveResubmissionType(denial.rootCause, denial.denialCodeId);

    // 2. Resolve Comment & Attachment
    const comment =
      input?.comment?.trim() ||
      appeal.appealDraft?.trim() ||
      denial.appealDraft?.trim() ||
      `Formal appeal rebuttal for denial ${denial.denialCodeId} on claim ${denial.claimId}.`;

    const attachmentS3Key = input?.attachmentDocumentId
      ? `eclaim/${denial.tenantId}/appeals/${appeal.id}/attachment-${input.attachmentDocumentId}.pdf`
      : null;

    // 3. Render eClaimLink Claim.Submission XML
    let xml: string;
    let facilityLicense =
      denial.case?.tenant?.facilityLicense || 'DHA-F-MEDEXA';
    const payerCode = denial.payer?.payerCode || 'DAMAN';

    if (denial.caseId && this.assembly) {
      try {
        const caseContext = await this.assembly.loadCaseContext(
          denial.caseId,
          denial.tenantId,
        );
        facilityLicense =
          caseContext.tenant?.facilityLicense || facilityLicense;

        const submission = await this.client().claimSubmission.findFirst({
          where: { caseId: denial.caseId, tenantId: denial.tenantId },
          orderBy: { createdAt: 'desc' },
        });

        const submissionFields = submission
          ? submissionFieldsFromCase(caseContext, submission)
          : {
              claimId: denial.claimId,
              payer: caseContext.payer,
              tpa: caseContext.coverage?.tpa ?? null,
              grossAed: denial.amountAed,
              patientShareAed: new Prisma.Decimal(0),
              netAed: denial.amountAed,
              dispositionFlag: 'PRODUCTION',
            };

        xml = renderClaimSubmissionXml(caseContext, submissionFields, {
          resubmissionType,
          comment,
          attachmentS3Key,
        });
      } catch {
        xml = this.renderStandaloneAppealXml({
          tenantLicense: facilityLicense,
          receiverId: payerCode,
          claimId: denial.claimId,
          amountAed: denial.amountAed,
          resubmissionType,
          comment,
          attachmentS3Key,
        });
      }
    } else {
      xml = this.renderStandaloneAppealXml({
        tenantLicense: facilityLicense,
        receiverId: payerCode,
        claimId: denial.claimId,
        amountAed: denial.amountAed,
        resubmissionType,
        comment,
        attachmentS3Key,
      });
    }

    // 4. Sign the XML document
    const signature = signClaimSubmissionXml(xml, facilityLicense);

    // 5. Transmit via EDCH / DHPO gateway adapter
    const uploadResult = uploadTransaction(xml);
    const transactionReference = uploadResult.transactionReference;

    // 6. Database atomic persistence
    const now = new Date();
    const result = await this.client().$transaction(async (tx: any) => {
      // Ensure or link ClaimSubmission
      let claimSub = await tx.claimSubmission.findFirst({
        where: { tenantId: denial.tenantId, claimId: denial.claimId },
      });

      if (!claimSub && denial.caseId) {
        claimSub = await tx.claimSubmission.create({
          data: {
            tenantId: denial.tenantId,
            caseId: denial.caseId,
            claimId: denial.claimId,
            payerId: denial.payerId,
            grossAed: denial.amountAed,
            netAed: denial.amountAed,
            status: ClaimSubmissionStatus.Rejected,
          },
        });
      }

      // Persist EclaimPayload
      let eclaimPayloadId: string = randomUUID();
      if (claimSub) {
        const payload = await tx.eclaimPayload.create({
          data: {
            tenantId: denial.tenantId,
            claimSubmissionId: claimSub.id,
            transactionType: EclaimTransactionType.Claim_Submission,
            senderId: facilityLicense,
            receiverId: payerCode,
            payerId: payerCode,
            xmlS3Key: `eclaim/${denial.tenantId}/appeals/${appeal.id}/payload-${randomUUID()}.xml`,
            signatureRef: signature.reference,
          },
        });
        eclaimPayloadId = payload.id;

        // Record lineage in resubmission table
        await tx.resubmission.create({
          data: {
            tenantId: denial.tenantId,
            caseId: denial.caseId || claimSub.caseId,
            claimSubmissionId: claimSub.id,
            status: ResubmissionStatus.Submitted,
            correctedDecision: PreAuthDecision.Approve,
            resubmissionType,
            comment,
            attachmentS3Key,
            notes: `Appeal submitted via Group J for denial ${denial.denialCodeId}`,
            submittedAt: now,
          },
        });
      }

      // Update Appeal to SUBMITTED
      const updatedAppeal = await tx.appeal.update({
        where: { id: appeal.id },
        data: {
          status: AppealStatus.SUBMITTED,
          transactionReference,
          eclaimPayloadId,
          submittedAt: now,
          appealDraft: comment,
        },
      });

      // Update DenialCase to PENDING
      const updatedDenial = await tx.denialCase.update({
        where: { id: denial.id },
        data: {
          status: AppealStatus.PENDING,
          transactionReference,
          eclaimPayloadId,
          submittedAt: now,
          appealStatusUpdatedAt: now,
        },
        include: denialListInclude,
      });

      // Record audit history event with cryptographic hash chaining
      await this.appendHistoryRecord(tx, {
        tenantId: denial.tenantId,
        denialCaseId: denial.id,
        eventType: 'SUBMISSION_DISPATCHED',
        fromStatus: denial.status,
        toStatus: AppealStatus.PENDING,
        actorName: actor,
        reason: `Appeal transmitted to DHPO/EDCH via eClaimLink XML (${resubmissionType})`,
        payload: {
          transactionReference,
          eclaimPayloadId,
          resubmissionType,
        },
      });

      return {
        transactionReference,
        eclaimPayloadId,
        resubmissionType,
        status: AppealStatus.PENDING,
        message: `Appeal submitted to payer via eClaimLink XML (${resubmissionType})`,
        appeal: updatedAppeal,
        denial: this.serializeDenial(updatedDenial),
      };
    });

    return result;
  }
}

