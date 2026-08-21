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
  ReconStatus,
  SubmissionStatus,
  VarianceStatus,
} from './enums';
import { AppealScoringService } from './services/appeal-scoring.service';
import { ExceptionGateService } from './services/exception-gate.service';
import { LineClassificationService } from './services/line-classification.service';
import { LineMatchingService } from './services/line-matching.service';
import { PaymentPostingService } from './services/payment-posting.service';
import { ReconciliationAgent } from './services/reconciliation-agent';
import { RemittanceIngestService } from './services/remittance-ingest.service';
import { RollupService } from './services/rollup.service';
import { VarianceService } from './services/variance.service';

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
  ) {
    this.seedMockData();
  }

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
    // 1. Resolve ClaimSubmission & Case
    let submission = this.submissions.get(dto.claimRef);
    if (!submission) {
      submission = {
        id: `sub-${dto.claimRef}`,
        tenantId,
        caseId: `case-${dto.claimRef}`,
        claimId: dto.claimRef,
        payerId: dto.idPayer ?? 'INS026',
        submissionStatus: SubmissionStatus.ACKNOWLEDGED,
      };
      this.submissions.set(dto.claimRef, submission);
    }

    let caseRef = this.cases.get(submission.caseId);
    if (!caseRef) {
      caseRef = {
        id: submission.caseId,
        caseRef: dto.claimRef,
        tenantId,
        payerId: submission.payerId,
        paymentStatus: PaymentStatus.NOT_DUE,
        status: 'PENDING',
        submissionStatus: submission.submissionStatus,
        serviceLines: dto.lines.map((l, idx) => ({
          id: `sline-${idx + 1}`,
          caseId: submission!.caseId,
          activityId: l.activityId,
          code: l.code,
          netAed: Number(l.netAed),
        })),
      };
      this.cases.set(caseRef.id, caseRef);
    }

    // 2. Execute Ingestion & Quarantine
    const ingestResult = this.ingestService.ingest(dto, {
      tenantId,
      claimSubmission: submission,
      allowReplay: dto.allowReplay,
      existingTransactionReferences: this.txRefs,
    });

    if (dto.transactionReference) {
      this.txRefs.add(dto.transactionReference);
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
    });

    this.remittances.set(agentResult.remittance.id, agentResult.remittance);
    this.reconciliations.set(agentResult.reconciliation.id, agentResult.reconciliation);
    for (const ex of agentResult.exceptions) {
      this.exceptions.set(ex.id, ex);
    }
    if (agentResult.variance) {
      this.variances.set(agentResult.variance.id, agentResult.variance);
    }

    return {
      status: 'Ingested',
      remittanceId: agentResult.remittance.id,
      claimId: dto.claimRef,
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
  ): Promise<RemittanceWorklistSummaryDto[]> {
    const list = Array.from(this.remittances.values()).filter((r) => r.tenantId === tenantId);
    return this.attachWorklistContext(list, query);
  }

  /**
   * Retrieve Remittance Detail
   */
  async getRemittanceById(id: string, tenantId = 'tenant-default'): Promise<RemittanceEntity> {
    const remittance = this.remittances.get(id);
    if (!remittance || remittance.tenantId !== tenantId) {
      throw new NotFoundException(`Remittance ${id} not found.`);
    }
    return remittance;
  }

  /**
   * Retrieve Claim Reconciliation Comparison
   */
  async getCaseReconciliation(caseId: string, tenantId = 'tenant-default'): Promise<ReconciliationEntity> {
    const recon = Array.from(this.reconciliations.values()).find(
      (r) => (r.caseId === caseId || r.claimId === caseId) && r.tenantId === tenantId,
    );
    if (!recon) {
      throw new NotFoundException(`No reconciliation found for case ${caseId}.`);
    }
    return recon;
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
    const recon = await this.getCaseReconciliation(caseId, tenantId);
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

    return {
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
  ): Promise<FlagVarianceResponseDto> {
    const recon = await this.getCaseReconciliation(caseId, tenantId);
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

    const result = this.varianceService.flagVariance({
      reconciliation: recon,
      remitLines,
      caseRef,
      reviewerId,
      reasonCode: dto.reasonCode,
      reasoning: dto.reasoning,
      ownerId: dto.ownerId,
      dueDate: dto.dueDate,
      existingOpenVariance,
    });

    this.variances.set(result.variance.id, result.variance);
    this.cases.set(caseRef.id, result.updatedCase);

    return {
      paymentStatus: result.updatedCase.paymentStatus,
      varianceId: result.variance.id,
      amountAed: result.variance.amountAed,
      denialRouted: result.variance.routedToAppeal,
      appealId: result.variance.appealId,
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
      }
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
    const recon = await this.getCaseReconciliation(caseId, tenantId);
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
    const recon = await this.getCaseReconciliation(caseId, tenantId);
    const exception = this.exceptions.get(exceptionId);

    if (!exception || exception.reconciliationId !== recon.id) {
      throw new NotFoundException(`Exception ${exceptionId} not found for case ${caseId}.`);
    }

    const allExceptions = Array.from(this.exceptions.values()).filter(
      (e) => e.reconciliationId === recon.id,
    );

    const result = this.exceptionGate.resolveException({
      exception,
      resolutionKind: dto.resolutionKind,
      notes: dto.notes,
      resolvedById: actorId,
      allExceptionsForRecon: allExceptions,
    });

    this.exceptions.set(exceptionId, result.resolvedException);
    recon.investigationStatus = result.updatedInvestigationStatus;
    this.reconciliations.set(recon.id, recon);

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
    const recon = await this.getCaseReconciliation(caseId, tenantId);
    recon.humanDecision = dto.decision;
    recon.overrideReason = dto.overrideReason ?? '';
    recon.reviewedById = reviewerId;
    recon.reviewedAt = new Date();
    recon.updatedAt = recon.reviewedAt;
    this.reconciliations.set(recon.id, recon);
    return {
      reconciliationId: recon.id,
      claimId: recon.claimId,
      humanDecision: dto.decision,
      overrideReason: dto.overrideReason ?? '',
      reviewedBy: reviewerId,
      reviewedAt: recon.reviewedAt.toISOString(),
      status: 'Reviewed',
    };
  }

  /**
   * Attaches worklist aggregation context
   */
  private attachWorklistContext(
    remittances: RemittanceEntity[],
    query?: RemittanceWorklistQueryDto,
  ): RemittanceWorklistSummaryDto[] {
    const results: RemittanceWorklistSummaryDto[] = [];

    for (const rem of remittances) {
      const recon = Array.from(this.reconciliations.values()).find((r) => r.remittanceId === rem.id);
      const status = recon?.status ?? ReconStatus.UNMATCHED;
      const investigationStatus = recon?.investigationStatus ?? InvestigationStatus.NONE;

      // Filter evaluation
      if (query?.status && status !== query.status) continue;
      if (query?.payer && rem.idPayer !== query.payer) continue;
      if (query?.investigationStatus && investigationStatus !== query.investigationStatus) continue;

      results.push({
        id: rem.id,
        paymentReference: rem.paymentReference,
        claimId: recon?.claimId ?? 'UNKNOWN',
        payerCode: rem.idPayer ?? 'INS026',
        billedAed: recon?.billedAed ?? 0.0,
        paidAed: recon?.paidAed ?? 0.0,
        varianceAed: recon?.varianceAed ?? 0.0,
        status,
        investigationStatus,
        lineCount: rem.lines?.length ?? 0,
        receivedAt: rem.receivedAt.toISOString(),
      });
    }

    return results;
  }

  private seedMockData() {
    const now = new Date();
    const mockRemittance: RemittanceEntity = {
      id: 'remit-sample-1',
      tenantId: 'tenant-default',
      claimSubmissionId: 'sub-CLM-1001',
      paymentReference: 'BT2600222032',
      transactionReference: 'DHPO-TX-1001',
      idPayer: 'INS026',
      dateSettlement: now,
      xmlS3Key: 'era/BT2600222032.xml',
      receivedAt: now,
      parseStatus: 'PARSED' as any,
      createdAt: now,
      updatedAt: now,
      lines: [
        {
          id: 'line-sample-1',
          tenantId: 'tenant-default',
          remittanceId: 'remit-sample-1',
          activityId: '77112',
          code: '99213',
          netAed: 300.0,
          paymentAmountAed: 300.0,
          status: 'MATCHED' as any,
          serviceLineId: 'sline-1',
          createdAt: now,
        },
      ],
    };
    this.remittances.set(mockRemittance.id, mockRemittance);

    const mockRecon: ReconciliationEntity = {
      id: 'recon-sample-1',
      tenantId: 'tenant-default',
      caseId: 'case-CLM-1001',
      claimId: 'CLM-1001',
      payerId: 'INS026',
      billedAed: 300.0,
      paidAed: 300.0,
      varianceAed: 0.0,
      status: ReconStatus.MATCHED,
      postedAt: null,
      remittanceId: mockRemittance.id,
      investigationStatus: InvestigationStatus.NONE,
      createdAt: now,
      updatedAt: now,
      remittance: mockRemittance,
    };
    this.reconciliations.set(mockRecon.id, mockRecon);
  }
}
