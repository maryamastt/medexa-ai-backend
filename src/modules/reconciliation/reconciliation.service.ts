import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  FlagVarianceDto,
  FlagVarianceResponseDto,
} from './dto/flag-variance.dto';
import {
  RemittanceIngestDto,
  RemittanceIngestResponseDto,
} from './dto/ingest-remittance.dto';
import {
  PostPaymentDto,
  PostPaymentResponseDto,
} from './dto/post-payment.dto';
import {
  RemittanceWorklistQueryDto,
  RemittanceWorklistSummaryDto,
} from './dto/remittance-worklist.dto';
import {
  ResolveExceptionDto,
  ResolveExceptionResponseDto,
} from './dto/resolve-exception.dto';
import {
  ResolveVarianceDto,
  ResolveVarianceResponseDto,
} from './dto/resolve-variance.dto';
import { ReviewAgentDecisionDto } from './dto/review-agent-decision.dto';
import {
  CaseReference,
  ClaimSubmissionReference,
  ReconciliationEntity,
  ReconExceptionEntity,
  RemitLineEntity,
  RemittanceEntity,
  VarianceEntity,
} from './entities/reconciliation.types';
import {
  AgentMode,
  InvestigationStatus,
  PaymentStatus,
  ReconExceptionResolutionKind,
  ReconStatus,
  SubmissionStatus,
  VarianceReasonCode,
  VarianceStatus,
} from './enums';
import { coerceResolutionKind, coerceVarianceReasonCode } from './compat';
import { AppealScoringService } from './services/appeal-scoring.service';
import { ExceptionGateService } from './services/exception-gate.service';
import { LineClassificationService } from './services/line-classification.service';
import { DenialsService } from '../denials/denials.service';
import { LineMatchingService } from './services/line-matching.service';
import { PaymentPostingService } from './services/payment-posting.service';
import { ReconciliationAgent } from './services/reconciliation-agent';
import { RemittanceIngestService } from './services/remittance-ingest.service';
import { RollupService } from './services/rollup.service';
import { VarianceService } from './services/variance.service';
import { ReconciliationRepository } from './reconciliation.repository';
import { isUuid } from '../../common/tenancy/tenant-context';

/**
 * Reconciliation Domain Facade Service:
 * Coordinates domain services and manages in-memory/repository state during the skeleton phase.
 */
@Injectable()
export class ReconciliationService {
  // In-memory state store for skeleton runtime
  private readonly remittances = new Map<string, RemittanceEntity>();
  private readonly reconciliations = new Map<string, ReconciliationEntity>();
  private readonly variances = new Map<string, VarianceEntity>();
  private readonly exceptions = new Map<string, ReconExceptionEntity>();
  private readonly cases = new Map<string, CaseReference>();
  private readonly submissions = new Map<string, ClaimSubmissionReference>();
  private readonly txRefs = new Set<string>();
  private readonly audits: Record<string, unknown>[] = [];

  constructor(
    private readonly agent: ReconciliationAgent,
    private readonly ingestService: RemittanceIngestService,
    private readonly matchingService: LineMatchingService,
    private readonly classificationService: LineClassificationService,
    private readonly rollupService: RollupService,
    private readonly exceptionGate: ExceptionGateService,
    private readonly paymentPosting: PaymentPostingService,
    private readonly varianceService: VarianceService,
    private readonly appealScoring: AppealScoringService,
    private readonly denialsService: DenialsService,
    private readonly repo: ReconciliationRepository,
  ) {}

  status() {
    return {
      status: 'ready',
      module: 'reconciliation',
      remittancesCount: this.remittances.size,
      reconciliationsCount: this.reconciliations.size,
      variancesCount: this.variances.size,
      openExceptionsCount: Array.from(this.exceptions.values()).filter(
        (e) => e.status === 'OPEN',
      ).length,
    };
  }

  /**
   * WP-79 Ingest Remittance Advice:
   * Deduplicates, isolates malformed rows, and executes WP-80..82 reconciliation pipeline.
   */
  async ingestRemittance(
    dto: RemittanceIngestDto,
    tenantId = 'tenant-default',
  ): Promise<RemittanceIngestResponseDto> {
    const claimRef =
      dto.claimRef ?? dto.claim_ref ?? dto.claim_id ?? 'UNKNOWN-CLAIM';
    const idPayer = dto.idPayer ?? dto.id_payer ?? 'INS026';
    const transactionReference =
      dto.transactionReference ?? dto.transaction_reference;
    const lines = dto.lines ?? [];
    const submittedActivities = dto.submittedActivities ?? dto.submitted_activities ?? [];
    const persist = this.repo.canPersist(tenantId);

    const mapActivities = (
      rows: typeof submittedActivities | typeof lines,
      caseId: string,
      serviceLines?: { id: string; activityId: string; code: string; netAed: number }[],
    ) =>
      rows.map((l: any, idx: number) => {
        const activityId = String(l.activityId ?? l.activity_id ?? idx + 1);
        const fromSpine = serviceLines?.find((s) => s.activityId === activityId);
        return {
          id: fromSpine?.id ?? `sline-${caseId}-${idx + 1}`,
          caseId,
          activityId,
          code: String(l.code ?? l.cpt_code ?? fromSpine?.code ?? 'UNKNOWN'),
          netAed: Number(l.netAed ?? l.net_aed ?? l.billed_amount ?? fromSpine?.netAed ?? 0),
        };
      });

    let spine = null as Awaited<ReturnType<ReconciliationRepository['ensureSpine']>> | null;
    if (persist) {
      const billedPreview =
        submittedActivities.length > 0
          ? submittedActivities.map((l: any, idx: number) => ({
              activityId: String(l.activityId ?? l.activity_id ?? idx + 1),
              code: String(l.code ?? l.cpt_code ?? 'UNKNOWN'),
              netAed: Number(l.netAed ?? l.net_aed ?? l.billed_amount ?? 0),
            }))
          : lines.map((l: any, idx: number) => ({
              activityId: String(l.activityId ?? l.activity_id ?? idx + 1),
              code: String(l.code ?? l.cpt_code ?? 'UNKNOWN'),
              netAed: Number(l.netAed ?? l.net_aed ?? l.billed_amount ?? 0),
            }));
      spine = await this.repo.ensureSpine(tenantId, claimRef, idPayer, billedPreview);
    }

    let submission = this.submissions.get(claimRef);
    if (spine) {
      submission = this.repo.toSubmission(spine, claimRef);
      this.submissions.set(claimRef, submission);
    } else if (!submission) {
      submission = {
        id: `sub-${claimRef}`,
        tenantId,
        caseId: `case-${claimRef}`,
        claimId: claimRef,
        payerId: idPayer,
        submissionStatus: SubmissionStatus.ACKNOWLEDGED,
      };
      this.submissions.set(claimRef, submission);
    }

    let caseRef = this.cases.get(submission.caseId);
    const billedLines =
      spine?.serviceLines ??
      (submittedActivities.length > 0
        ? mapActivities(submittedActivities, submission.caseId)
        : mapActivities(lines, submission.caseId));
    if (spine) {
      caseRef = this.repo.toCaseRef(spine, claimRef);
      this.cases.set(caseRef.id, caseRef);
    } else if (!caseRef) {
      caseRef = {
        id: submission.caseId,
        caseRef: claimRef,
        tenantId,
        payerId: submission.payerId,
        paymentStatus: PaymentStatus.NOT_DUE,
        status: 'PENDING',
        submissionStatus: submission.submissionStatus,
        serviceLines: billedLines,
      };
      this.cases.set(caseRef.id, caseRef);
    } else if (submittedActivities.length > 0) {
      caseRef.serviceLines = billedLines;
      this.cases.set(caseRef.id, caseRef);
    }

    const existingTxRefs = new Set(this.txRefs);
    if (persist && transactionReference) {
      if (await this.repo.hasTransactionReference(tenantId, transactionReference)) {
        existingTxRefs.add(transactionReference);
      }
    }

    // 2. Execute Ingestion & Quarantine
    const ingestResult = this.ingestService.ingest(dto, {
      tenantId,
      claimSubmission: submission,
      allowReplay: dto.allowReplay ?? dto.allow_replay,
      existingTransactionReferences: existingTxRefs,
    });

    if (transactionReference) {
      this.txRefs.add(transactionReference);
    }

    // 3. Execute End-to-End Reconciliation Pipeline
    const agentResult = this.agent.executeReconciliation({
      tenantId,
      remittance: ingestResult.remittance,
      remitLines: ingestResult.remittance.lines ?? [],
      claimSubmission: submission,
      caseRef,
      mode: AgentMode.ASSISTED,
      parseErrors: ingestResult.quarantinedErrors,
      reconciliation: ingestResult.reconciliation,
    });

    this.remittances.set(agentResult.remittance.id, agentResult.remittance);
    this.reconciliations.set(agentResult.reconciliation.id, agentResult.reconciliation);
    for (const ex of agentResult.exceptions) {
      this.exceptions.set(ex.id, ex);
    }
    if (agentResult.variance) {
      this.variances.set(agentResult.variance.id, agentResult.variance);
    }

    if (persist) {
      await this.repo.saveIngestGraph({
        tenantId,
        remittance: agentResult.remittance,
        reconciliation: {
          ...agentResult.reconciliation,
          payerId: spine!.payerId,
          caseId: spine!.caseId,
        },
        exceptions: agentResult.exceptions,
        variance: agentResult.variance,
        caseRef,
      });
    }

    return {
      status: 'Ingested',
      remittanceId: agentResult.remittance.id,
      claimId: claimRef,
      lineCount: agentResult.lines.length,
      parseErrors: ingestResult.quarantinedErrors.length > 0 ? ingestResult.quarantinedErrors : undefined,
    };
  }

  /**
   * List Remittances Worklist
   */
  async getRemittanceWorklist(
    tenantId = 'tenant-default',
    query?: RemittanceWorklistQueryDto,
  ) {
    if (this.repo.canPersist(tenantId)) {
      const ctx = await this.repo.loadWorklistContext(tenantId);
      for (const rem of ctx.remittances) this.remittances.set(rem.id, rem);
      for (const rec of ctx.reconciliations) this.reconciliations.set(rec.id, rec);
      for (const c of ctx.cases) this.cases.set(c.id, c);
      for (const v of ctx.variances) this.variances.set(v.id, v);
      for (const e of ctx.exceptions) this.exceptions.set(e.id, e);
      return this.attachWorklistContext(ctx.remittances, query);
    }

    let list = Array.from(this.remittances.values()).filter(
      (r) =>
        !tenantId ||
        tenantId === 'tenant-default' ||
        r.tenantId === tenantId ||
        r.tenantId === 'tenant-default',
    );
    if (list.length === 0 && this.remittances.size > 0) {
      list = Array.from(this.remittances.values());
    }
    return this.attachWorklistContext(list, query);
  }

  /**
   * Retrieve Remittance Detail
   */
  async getRemittanceById(id: string, tenantId = 'tenant-default'): Promise<RemittanceEntity> {
    if (this.repo.canPersist(tenantId)) {
      const fromDb = await this.repo.getRemittance(tenantId, id);
      if (fromDb) {
        this.remittances.set(fromDb.id, fromDb);
        return fromDb;
      }
    }
    const remittance = this.remittances.get(id);
    if (!remittance) {
      throw new NotFoundException(`Remittance ${id} not found.`);
    }
    return remittance;
  }

  /**
   * Retrieve Claim Reconciliation Comparison
   */
  async getCaseReconciliation(caseId: string, tenantId = 'tenant-default') {
    const recon = await this.loadRecon(caseId, tenantId);
    return this.formatReconDetail(recon);
  }

  private async loadRecon(caseId: string, tenantId?: string): Promise<ReconciliationEntity> {
    if (tenantId && this.repo.canPersist(tenantId)) {
      const found = await this.repo.findReconciliation(tenantId, caseId);
      if (found) {
        this.reconciliations.set(found.recon.id, found.recon);
        if (found.remittance) this.remittances.set(found.remittance.id, found.remittance);
        if (found.caseRef) this.cases.set(found.caseRef.id, found.caseRef);
        if (found.variance) this.variances.set(found.variance.id, found.variance);
        for (const e of found.exceptions) this.exceptions.set(e.id, e);
        return found.recon;
      }
    }
    const matchingRecons = Array.from(this.reconciliations.values()).filter(
      (r) =>
        r.caseId === caseId ||
        r.claimId === caseId ||
        r.id === caseId ||
        r.remittanceId === caseId,
    );
    const recon = matchingRecons[matchingRecons.length - 1];
    if (!recon) {
      throw new NotFoundException(`No reconciliation found for case ${caseId}.`);
    }
    return recon;
  }

  private formatReconDetail(recon: ReconciliationEntity) {

    const remittance = recon.remittanceId ? this.remittances.get(recon.remittanceId) : null;
    const remitLines = remittance?.lines ?? [];
    const caseRef = this.cases.get(recon.caseId);
    const varianceCase = Array.from(this.variances.values()).find(
      (v) => v.reconciliationId === recon.id,
    );

    const formattedLines = remitLines.map((l) => ({
      id: l.id,
      activity_id: l.activityId,
      code: l.code,
      cpt_code: l.code,
      billed_amount: l.netAed,
      paid_amount: l.paymentAmountAed,
      variance: l.varianceAed ?? Math.round((l.netAed - l.paymentAmountAed) * 100) / 100,
      denial_code: l.denialCodeId ?? '',
      adjustment_reason: l.adjustmentReason ?? '',
      inferred_reason:
        l.adjustmentReason ?? (l.denialCodeId ? `Denial ${l.denialCodeId}` : 'Service payment'),
      line_status: l.status,
      status: l.status,
    }));

    return {
      ...recon,
      id: recon.id,
      remittance_number: remittance?.paymentReference ?? `REC-${recon.id}`,
      claim_id: recon.caseId,
      claim_number: recon.claimId,
      claim_ref: recon.claimId,
      patient_name: caseRef?.patientName ?? 'Sara Al-Nuaimi',
      payer_name: caseRef?.payerName ?? 'Daman Insurance',
      billed_amount: recon.billedAed,
      paid_amount: recon.paidAed,
      variance_amount: recon.varianceAed,
      lines: formattedLines,
      remittance,
      variance_case: varianceCase
        ? {
            id: varianceCase.id,
            reconciliation: varianceCase.reconciliationId,
            remit_line: varianceCase.remitLineId,
            amount_aed: varianceCase.amountAed,
            denial_code: varianceCase.denialCodeId,
            reason: varianceCase.reason,
            reason_code: varianceCase.reasonCode,
            status: varianceCase.status,
            owner: varianceCase.ownerId,
            due_at: varianceCase.dueAt?.toISOString() ?? null,
            resolved_aed: varianceCase.resolvedAed,
            routed_to_appeal: varianceCase.routedToAppeal,
            appeal_id: varianceCase.appealId,
            created_at: varianceCase.createdAt?.toISOString() ?? new Date().toISOString(),
          }
        : null,
    };
  }

  /**
   * Re-run Reconciliation Pipeline
   */
  async rerunReconciliation(
    caseId: string,
    remittanceId?: string,
    tenantId = 'tenant-default',
  ) {
    const recon = await this.loadRecon(caseId, tenantId);
    const resolvedRemitId = remittanceId ?? recon.remittanceId;
    const remittance = resolvedRemitId ? this.remittances.get(resolvedRemitId) : null;
    if (!remittance) {
      throw new NotFoundException(`Remittance ${resolvedRemitId} not found.`);
    }

    const submission = this.submissions.get(recon.claimId) ?? {
      id: `sub-${recon.claimId}`,
      tenantId,
      caseId: recon.caseId,
      claimId: recon.claimId,
      payerId: recon.payerId,
      submissionStatus: SubmissionStatus.ACKNOWLEDGED,
    };

    const caseRef = this.cases.get(recon.caseId) ?? {
      id: recon.caseId,
      caseRef: recon.claimId,
      tenantId,
      payerId: recon.payerId,
      paymentStatus: PaymentStatus.NOT_DUE,
      status: 'PENDING',
      submissionStatus: submission.submissionStatus,
    };

    const agentResult = this.agent.executeReconciliation({
      tenantId,
      remittance,
      remitLines: remittance.lines ?? [],
      claimSubmission: submission,
      caseRef,
      mode: AgentMode.ASSISTED,
    });

    this.remittances.set(agentResult.remittance.id, agentResult.remittance);
    this.reconciliations.set(agentResult.reconciliation.id, agentResult.reconciliation);
    for (const ex of agentResult.exceptions) {
      this.exceptions.set(ex.id, ex);
    }
    if (agentResult.variance) {
      this.variances.set(agentResult.variance.id, agentResult.variance);
    }

    if (this.repo.canPersist(tenantId)) {
      await this.repo.saveIngestGraph({
        tenantId,
        remittance: agentResult.remittance,
        reconciliation: agentResult.reconciliation,
        exceptions: agentResult.exceptions,
        variance: agentResult.variance,
        caseRef,
      });
    }

    return {
      status: 'ok',
      claimId: recon.claimId,
      reconciliationId: agentResult.reconciliation.id,
      varianceAed: agentResult.reconciliation.varianceAed,
      reconciliationStatus: agentResult.reconciliation.status,
    };
  }

  /**
   * WP-83 Post Payment Settlement
   */
  async postPayment(
    caseId: string,
    dto: PostPaymentDto,
    tenantId = 'tenant-default',
    reviewerId = 'user-reviewer',
  ): Promise<PostPaymentResponseDto> {
    const recon = await this.loadRecon(caseId, tenantId);
    const caseRef = this.cases.get(recon.caseId) ?? {
      id: recon.caseId,
      caseRef: recon.claimId,
      tenantId,
      payerId: recon.payerId,
      paymentStatus: PaymentStatus.NOT_DUE,
      status: 'PENDING',
      submissionStatus: SubmissionStatus.ACKNOWLEDGED,
    };

    const result = this.paymentPosting.postPayment({
      reconciliation: recon,
      caseRef,
      reviewerId,
      note: dto.note,
    });

    this.reconciliations.set(recon.id, result.updatedReconciliation);
    this.cases.set(caseRef.id, result.updatedCase);
    this.audits.push(result.auditPayload);

    if (this.repo.canPersist(tenantId)) {
      await this.repo.updateReconciliation(tenantId, result.updatedReconciliation);
      if (isUuid(caseRef.id)) {
        await this.repo.updateCasePayment(
          tenantId,
          caseRef.id,
          result.updatedCase.paymentStatus,
          result.updatedCase.status,
        );
      }
    }

    return {
      claim_status: 'Paid',
      payment_status: 'Paid',
      posted_at: result.postedAt.toISOString(),
      reconciliation_id: recon.id,
      paymentStatus: result.newPaymentStatus,
      postedAt: result.postedAt.toISOString(),
      reconciliationId: recon.id,
      claimId: recon.claimId,
    };
  }

  /**
   * WP-84 Flag Variance & WP-85 Route to Appeal
   */
  async flagVariance(
    caseId: string,
    dto: FlagVarianceDto,
    tenantId = 'tenant-default',
    reviewerId = 'user-reviewer',
  ): Promise<any> {
    const recon = await this.loadRecon(caseId, tenantId);
    const remittance = recon.remittanceId ? this.remittances.get(recon.remittanceId) : null;
    const remitLines = remittance?.lines ?? [];

    const caseRef = this.cases.get(recon.caseId) ?? {
      id: recon.caseId,
      caseRef: recon.claimId,
      tenantId,
      payerId: recon.payerId,
      paymentStatus: PaymentStatus.NOT_DUE,
      status: 'PENDING',
      submissionStatus: SubmissionStatus.ACKNOWLEDGED,
    };

    const existingOpenVariance = Array.from(this.variances.values()).find(
      (v) => v.reconciliationId === recon.id && v.status === VarianceStatus.INVESTIGATING,
    );

    const reasonCode =
      dto.reasonCode ??
      coerceVarianceReasonCode(
        dto.reason_code ?? dto.variance_reason ?? dto.varianceReason,
      ) ??
      VarianceReasonCode.GENUINE_UNDERPAYMENT;

    const reasoning = dto.reasoning ?? '';
    const dueDate = dto.dueDate ?? (dto as any).due_date;

    const result = this.varianceService.flagVariance({
      reconciliation: recon,
      remitLines,
      caseRef,
      reviewerId,
      reasonCode,
      reasoning,
      ownerId: dto.ownerId,
      dueDate,
      existingOpenVariance,
    });

    this.variances.set(result.variance.id, result.variance);
    this.cases.set(caseRef.id, result.updatedCase);
    this.audits.push(result.auditPayload);

    if (this.repo.canPersist(tenantId)) {
      await this.repo.upsertVariance(tenantId, result.variance);
      if (isUuid(caseRef.id)) {
        await this.repo.updateCasePayment(
          tenantId,
          caseRef.id,
          result.updatedCase.paymentStatus,
          result.updatedCase.status,
        );
      }
    }

    const denialDisplayId = recon.claimId.startsWith('APL-')
      ? recon.claimId
      : `APL-${recon.claimId.replace(/^(CLM|clm)[-_]?/, '')}`;

    const payload = {
      claim_status: result.updatedCase.status || 'Pending',
      payment_status:
        result.updatedCase.paymentStatus === PaymentStatus.PAID
          ? 'Paid'
          : result.updatedCase.paymentStatus === PaymentStatus.RECONCILED
          ? 'Reconciled'
          : 'PartiallyPaid',
      variance: {
        id: result.variance.id,
        reconciliation: result.variance.reconciliationId,
        remit_line: result.variance.remitLineId,
        amount_aed: result.variance.amountAed,
        denial_code: result.variance.denialCodeId,
        reason: result.variance.reason,
        reason_code: result.variance.reasonCode,
        status: result.variance.status,
        owner: result.variance.ownerId,
        due_at: result.variance.dueAt?.toISOString() ?? null,
        resolved_aed: result.variance.resolvedAed,
        routed_to_appeal: result.variance.routedToAppeal,
        appeal_id: result.variance.appealId,
        created_at: result.variance.createdAt.toISOString(),
      },
      denial_routed: result.variance.routedToAppeal,
      appeal_id: denialDisplayId,
      denial: null as Record<string, unknown> | null,
      paymentStatus: result.updatedCase.paymentStatus,
      varianceId: result.variance.id,
      amountAed: result.variance.amountAed,
      denialRouted: result.variance.routedToAppeal,
      appealId: result.variance.appealId,
    };

    if (result.variance.routedToAppeal) {
      const d = await this.denialsService.upsertDenial({
        id: denialDisplayId,
        denial_id: result.variance.id,
        denial_number: denialDisplayId,
        claimId: recon.claimId,
        patientName: caseRef.patientName ?? '—',
        payer: caseRef.payerName ?? (recon.payerId ?? '—'),
        amountAed: result.variance.amountAed,
        denialCode: result.variance.denialCodeId ?? 'PRCE-002',
        denialReason: result.variance.reason ?? 'Disputed shortfall',
        status: 'Pending',
        tenantId,
        payerId: isUuid(recon.payerId) ? recon.payerId : undefined,
        caseId: isUuid(recon.caseId) ? recon.caseId : undefined,
      });
      payload.denial = {
        id: d.id,
        denial_id: d.denial_id,
        denial_number: d.denial_number,
        appeal_id: result.variance.appealId ?? d.id,
        claimId: d.claimId,
        patientName: d.patientName,
        payer: d.payer,
        amountAed: d.amountAed,
        denialCode: d.denialCode,
        denialReason: d.denialReason,
        status: d.status,
        filedAt: d.filedAt,
      };
    }

    return payload;
  }

  /**
   * Resolve Disputed Variance by Case ID (FE compatibility)
   */
  async resolveVarianceForCase(
    caseId: string,
    body: any,
    tenantId = 'tenant-default',
    actorId = 'user-reviewer',
  ) {
    const recon = await this.loadRecon(caseId, tenantId);
    const variance = Array.from(this.variances.values()).find(
      (v) => v.reconciliationId === recon.id && v.status === VarianceStatus.INVESTIGATING,
    );
    if (!variance) {
      throw new NotFoundException(`No open investigating variance found for case ${caseId}.`);
    }

    const outcome = body.outcome ?? body.resolution ?? 'recovered';
    const resolution =
      String(outcome).toLowerCase() === 'written_off' || String(outcome).toLowerCase() === 'writtenoff'
        ? VarianceStatus.WRITTEN_OFF
        : VarianceStatus.RECOVERED;

    const resolvedAed = body.resolved_amount ?? body.resolvedAed ?? (resolution === VarianceStatus.RECOVERED ? variance.amountAed : 0);

    const resolveRes = await this.resolveVariance(
      variance.id,
      {
        resolution,
        resolvedAed,
        notes: body.notes ?? body.reasoning ?? 'Resolved via dashboard',
      },
      tenantId,
      actorId,
    );

    return {
      claim_status: resolution === VarianceStatus.RECOVERED ? 'Paid' : 'Reconciled',
      payment_status: resolution === VarianceStatus.RECOVERED ? 'Paid' : 'Reconciled',
      variance: {
        id: variance.id,
        status: resolveRes.status,
        resolved_aed: resolveRes.resolvedAed,
      },
      outcome,
    };
  }

  /**
   * Resolve Disputed Variance
   */
  async resolveVariance(
    varianceId: string,
    dto: ResolveVarianceDto,
    tenantId = 'tenant-default',
    actorId = 'user-reviewer',
  ): Promise<ResolveVarianceResponseDto> {
    const variance = this.variances.get(varianceId);
    if (!variance || variance.tenantId !== tenantId) {
      throw new NotFoundException(`Variance ${varianceId} not found.`);
    }

    const result = this.varianceService.resolveVariance({
      variance,
      resolution: dto.resolution,
      resolvedAed: dto.resolvedAed,
      notes: dto.notes,
      actorId,
    });

    this.variances.set(varianceId, result.resolvedVariance);

    const recon = this.reconciliations.get(variance.reconciliationId);
    if (recon) {
      if (!recon.postedAt) {
        recon.postedAt = result.resolvedVariance.resolvedAt ?? new Date();
        recon.updatedAt = new Date();
        this.reconciliations.set(recon.id, recon);
      }
      const caseRef = this.cases.get(recon.caseId);
      if (caseRef) {
        caseRef.paymentStatus =
          result.resolvedVariance.status === VarianceStatus.RECOVERED
            ? PaymentStatus.PAID
            : PaymentStatus.RECONCILED;
        this.cases.set(caseRef.id, caseRef);
        if (this.repo.canPersist(tenantId) && isUuid(caseRef.id)) {
          await this.repo.updateCasePayment(
            tenantId,
            caseRef.id,
            caseRef.paymentStatus,
            caseRef.status,
          );
        }
      }
      if (this.repo.canPersist(tenantId)) {
        await this.repo.updateReconciliation(tenantId, recon);
      }
    }

    if (this.repo.canPersist(tenantId)) {
      await this.repo.upsertVariance(tenantId, result.resolvedVariance);
    }

    return {
      varianceId,
      status: result.resolvedVariance.status,
      resolvedAed: result.resolvedVariance.resolvedAed,
      resolvedAt: result.resolvedVariance.resolvedAt?.toISOString() ?? new Date().toISOString(),
    };
  }

  /**
   * WP-86 Get Exceptions for Claim
   */
  async getExceptions(caseId: string, tenantId = 'tenant-default'): Promise<ReconExceptionEntity[]> {
    const recon = await this.loadRecon(caseId, tenantId);
    return Array.from(this.exceptions.values()).filter((e) => e.reconciliationId === recon.id);
  }

  /**
   * WP-86 Resolve Exception & Clear Gate
   */
  async resolveException(
    caseId: string,
    exceptionId: string,
    dto: ResolveExceptionDto,
    tenantId = 'tenant-default',
    actorId = 'user-investigator',
  ): Promise<ResolveExceptionResponseDto> {
    const recon = await this.loadRecon(caseId, tenantId);
    const exception = this.exceptions.get(exceptionId);

    if (!exception || exception.reconciliationId !== recon.id) {
      throw new NotFoundException(`Exception ${exceptionId} not found for case ${caseId}.`);
    }

    const allExceptions = Array.from(this.exceptions.values()).filter(
      (e) => e.reconciliationId === recon.id,
    );

    const resolutionKind =
      dto.resolutionKind ??
      coerceResolutionKind(dto.resolution_kind) ??
      ReconExceptionResolutionKind.CORRELATED;

    const result = this.exceptionGate.resolveException({
      exception,
      resolutionKind,
      notes: dto.notes,
      resolvedById: actorId,
      allExceptionsForRecon: allExceptions,
    });

    this.exceptions.set(exceptionId, result.resolvedException);
    recon.investigationStatus = result.updatedInvestigationStatus;
    this.reconciliations.set(recon.id, recon);

    if (this.repo.canPersist(tenantId)) {
      await this.repo.upsertException(tenantId, result.resolvedException);
      await this.repo.updateReconciliation(tenantId, recon);
    }

    if (resolutionKind === ReconExceptionResolutionKind.CORRELATED) {
      await this.recomputeAfterException(recon, result.resolvedException, tenantId);
    }

    return {
      exceptionId,
      status: result.resolvedException.status,
      resolutionKind: String(result.resolvedException.resolutionKind),
      resolvedAt: result.resolvedException.resolvedAt?.toISOString() ?? new Date().toISOString(),
      reconciliationInvestigationStatus: result.updatedInvestigationStatus,
    };
  }

  /**
   * Human Review & Override of Agent Rollup Decision
   */
  async reviewAgentDecision(
    caseId: string,
    dto: ReviewAgentDecisionDto,
    tenantId = 'tenant-default',
    reviewerId = 'user-reviewer',
  ) {
    const recon = await this.loadRecon(caseId, tenantId);
    recon.humanDecision = dto.decision;
    recon.overrideReason = dto.overrideReason ?? '';
    recon.humanReviewStatus = dto.decision === 'reject' ? 'rejected' : 'accepted';
    recon.reviewedById = reviewerId;
    recon.reviewedAt = new Date();
    recon.updatedAt = recon.reviewedAt;
    this.reconciliations.set(recon.id, recon);
    if (this.repo.canPersist(tenantId)) {
      await this.repo.updateReconciliation(tenantId, recon);
    }
    return {
      reconciliationId: recon.id,
      claimId: recon.claimId,
      humanDecision: dto.decision,
      human_review_status: recon.humanReviewStatus,
      overrideReason: dto.overrideReason ?? '',
      reviewedBy: reviewerId,
      reviewedAt: recon.reviewedAt.toISOString(),
      status: 'Reviewed',
    };
  }

  /**
   * WP-86: after a Correlated resolution, re-match/classify/rollup so claim-level variance updates.
   */
  private async recomputeAfterException(
    recon: ReconciliationEntity,
    exception: ReconExceptionEntity,
    tenantId: string,
  ) {
    const remittance = recon.remittanceId ? this.remittances.get(recon.remittanceId) : null;
    const caseRef = this.cases.get(recon.caseId);
    if (!remittance || !caseRef) return;

    const extraLine = (remittance.lines ?? []).find((l) => l.activityId === exception.activityId);
    if (extraLine && !(caseRef.serviceLines ?? []).some((s) => s.activityId === extraLine.activityId)) {
      caseRef.serviceLines = [
        ...(caseRef.serviceLines ?? []),
        {
          id: `sline-correlated-${extraLine.activityId}`,
          caseId: caseRef.id,
          activityId: extraLine.activityId,
          code: extraLine.code,
          netAed: extraLine.netAed,
        },
      ];
      this.cases.set(caseRef.id, caseRef);
    }

    const submission = this.submissions.get(recon.claimId) ?? {
      id: `sub-${recon.claimId}`,
      tenantId,
      caseId: recon.caseId,
      claimId: recon.claimId,
      payerId: recon.payerId,
      submissionStatus: SubmissionStatus.ACKNOWLEDGED,
    };

    const agentResult = this.agent.executeReconciliation({
      tenantId,
      remittance,
      remitLines: remittance.lines ?? [],
      claimSubmission: submission,
      caseRef,
      mode: AgentMode.ASSISTED,
      existingExceptions: Array.from(this.exceptions.values()).filter(
        (e) => e.reconciliationId === recon.id,
      ),
    });

    this.remittances.set(agentResult.remittance.id, agentResult.remittance);
    this.reconciliations.set(recon.id, {
      ...agentResult.reconciliation,
      id: recon.id,
    });
    if (this.repo.canPersist(tenantId)) {
      await this.repo.saveIngestGraph({
        tenantId,
        remittance: agentResult.remittance,
        reconciliation: { ...agentResult.reconciliation, id: recon.id },
        exceptions: agentResult.exceptions,
        variance: agentResult.variance,
        caseRef,
      });
    }
  }

  /**
   * Attaches worklist aggregation context
   */
  private attachWorklistContext(
    remittances: RemittanceEntity[],
    query?: RemittanceWorklistQueryDto,
  ): any[] {
    const results: any[] = [];

    for (const rem of remittances) {
      const recon = Array.from(this.reconciliations.values()).find((r) => r.remittanceId === rem.id);
      const status = recon?.status ?? ReconStatus.UNMATCHED;
      const investigationStatus = recon?.investigationStatus ?? InvestigationStatus.NONE;
      const caseRef = recon ? this.cases.get(recon.caseId) : null;
      const varianceCase = recon
        ? Array.from(this.variances.values()).find((v) => v.reconciliationId === recon.id)
        : null;
      const exceptionsForRecon = recon
        ? Array.from(this.exceptions.values()).filter((e) => e.reconciliationId === recon.id && e.status === 'OPEN')
        : [];

      // Filter evaluation
      if (query?.status && status !== query.status) continue;
      if (query?.payer && rem.idPayer !== query.payer) continue;
      if (query?.investigationStatus && investigationStatus !== query.investigationStatus) continue;

      const denialCodes = (rem.lines ?? [])
        .map((l) => l.denialCodeId)
        .filter(Boolean) as string[];

      const formattedStatus =
        status === ReconStatus.MATCHED
          ? 'Matched'
          : status === ReconStatus.UNDERPAID
          ? 'Underpaid'
          : status === ReconStatus.SHORT_PAID
          ? 'Short-paid'
          : 'Unmatched';

      const isPaid = Boolean(recon?.postedAt || caseRef?.paymentStatus === PaymentStatus.PAID);
      const isReconciled = caseRef?.paymentStatus === PaymentStatus.RECONCILED;
      const isPartiallyPaid =
        caseRef?.paymentStatus === PaymentStatus.PARTIALLY_PAID ||
        (recon?.varianceAed != null && recon.varianceAed > 0);

      const paymentStatusStr = isPaid
        ? 'Paid'
        : isReconciled
        ? 'Reconciled'
        : isPartiallyPaid
        ? 'PartiallyPaid'
        : 'Pending';

      const claimStatusStr = isPaid
        ? 'Paid'
        : isReconciled
        ? 'Reconciled'
        : caseRef?.status ?? (status === ReconStatus.MATCHED ? 'Approved' : 'Adjudicated');

      const isUnderpaid =
        status === ReconStatus.UNDERPAID || Boolean(varianceCase?.routedToAppeal);
      const isWrittenOff = varianceCase?.status === VarianceStatus.WRITTEN_OFF;
      const isRecovered = varianceCase?.status === VarianceStatus.RECOVERED;

      const denialStatus = isWrittenOff
        ? 'written_off'
        : isRecovered
        ? 'won'
        : isUnderpaid
        ? 'in_appeal'
        : null;

      const formattedInvestigationStatus =
        investigationStatus === InvestigationStatus.OPEN ||
        String(investigationStatus).toUpperCase() === 'OPEN' ||
        exceptionsForRecon.length > 0
          ? 'Open'
          : investigationStatus === InvestigationStatus.RESOLVED ||
            String(investigationStatus).toUpperCase() === 'RESOLVED'
          ? 'Resolved'
          : 'None';

      const denialNumber =
        varianceCase?.appealId
          ? recon?.claimId?.startsWith('APL-')
            ? recon.claimId
            : `APL-${recon?.claimId?.replace(/^(CLM|clm)[-_]?/, '')}`
          : varianceCase?.routedToAppeal
          ? `APL-${recon?.claimId?.replace(/^(CLM|clm)[-_]?/, '')}`
          : null;

      results.push({
        id: rem.id,
        remittance_number: rem.paymentReference,
        paymentReference: rem.paymentReference,
        claim_id: recon?.caseId ?? null,
        claimId: recon?.claimId ?? '—',
        claim_number: recon?.claimId ?? '—',
        claim_ref: recon?.claimId ?? '—',
        patient_name: caseRef?.patientName ?? '—',
        payer_name: caseRef?.payerName ?? rem.idPayer ?? '—',
        payerCode: rem.idPayer ?? '—',
        billed_amount: recon?.billedAed ?? 0.0,
        billedAed: recon?.billedAed ?? 0.0,
        paid_amount: recon?.paidAed ?? 0.0,
        paidAed: recon?.paidAed ?? 0.0,
        variance_amount: recon?.varianceAed ?? 0.0,
        varianceAed: recon?.varianceAed ?? 0.0,
        status: formattedStatus,
        claim_status: claimStatusStr,
        payment_status: paymentStatusStr,
        posted_at: recon?.postedAt?.toISOString() ?? null,
        paid_at: rem.dateSettlement?.toISOString() ?? null,
        created_at: rem.createdAt?.toISOString() ?? new Date().toISOString(),
        decision: recon?.decision ?? null,
        confidence: recon?.confidence ?? null,
        recommended_action: recon?.recommendedAction ?? null,
        explanation: recon?.explanation ?? null,
        risk_flags: recon?.riskFlags ?? [],
        cited_rule_ids: recon?.citedRuleIds ?? [],
        human_review_status:
          recon?.humanReviewStatus ?? (recon?.humanDecision ? 'accepted' : null),
        denial_id:
          varianceCase?.appealId ??
          (varianceCase?.routedToAppeal ? varianceCase.id : null),
        denial_number: denialNumber,
        denial_status: denialStatus,
        appeal_status: varianceCase?.routedToAppeal ? 'OPEN' : null,
        investigation_status: formattedInvestigationStatus,
        investigationStatus: formattedInvestigationStatus,
        open_exception_count: exceptionsForRecon.length,
        openExceptionCount: exceptionsForRecon.length,
        denial_codes: denialCodes,
        denialCodes,
        lineCount: rem.lines?.length ?? 0,
        receivedAt: rem.receivedAt.toISOString(),
        variance_case: varianceCase
          ? {
              id: varianceCase.id,
              reconciliation: varianceCase.reconciliationId,
              remit_line: varianceCase.remitLineId,
              amount_aed: varianceCase.amountAed,
              denial_code: varianceCase.denialCodeId,
              reason: varianceCase.reason,
              reason_code: varianceCase.reasonCode,
              status: varianceCase.status,
              owner: varianceCase.ownerId,
              due_at: varianceCase.dueAt?.toISOString() ?? null,
              resolved_aed: varianceCase.resolvedAed,
              routed_to_appeal: varianceCase.routedToAppeal,
              appeal_id: varianceCase.appealId,
              created_at: varianceCase.createdAt?.toISOString() ?? new Date().toISOString(),
            }
          : null,
      });
    }

    return results;
  }
}
