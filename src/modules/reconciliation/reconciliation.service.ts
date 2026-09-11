import { Injectable, Logger } from '@nestjs/common';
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
import { ReviewCrossEraSuggestionDto } from './dto/review-cross-era.dto';
import { ReconciliationExecutionContext } from './reconciliation-execution-context';
import { AgentMode } from './enums';
import { DomainEventEnvelope } from '../../common/contracts/domain-events';
import { ReconStateService } from './services/recon-state.service';
import { ReconWorklistService } from './services/recon-worklist.service';
import { ReconExecutionService } from './services/recon-execution.service';
import { ReconVarianceManagerService } from './services/recon-variance-manager.service';
import { ReconExceptionResolutionService } from './services/recon-exception-resolution.service';
import { ReconReviewService } from './services/recon-review.service';

/**
 * ReconciliationService
 *
 * Facade coordinating domain operations across sub-services:
 * - ReconWorklistService: Worklist, remittance details, status, aggregation
 * - ReconExecutionService: Ingest, rerun, auto-posting, agent evaluation
 * - ReconVarianceManagerService: Variance flagging, resolution, denial routing
 * - ReconExceptionResolutionService: Exception investigation and gate clearance
 * - ReconReviewService: Human review, assist graduation, divergences, learning feed
 * - ReconStateService: Shared tenant/claim state and event dispatching
 */
@Injectable()
export class ReconciliationService {
  private readonly logger = new Logger(ReconciliationService.name);

  constructor(
    private readonly state: ReconStateService,
    private readonly worklist: ReconWorklistService,
    private readonly execution: ReconExecutionService,
    private readonly varianceManager: ReconVarianceManagerService,
    private readonly exceptionResolution: ReconExceptionResolutionService,
    private readonly review: ReconReviewService,
  ) {}

  // Backwards-compatible accessors to in-memory state
  get remittances() { return this.state.remittances; }
  get reconciliations() { return this.state.reconciliations; }
  get variances() { return this.state.variances; }
  get exceptions() { return this.state.exceptions; }
  get audits() { return this.state.audits; }
  get cases() { return this.state.cases; }
  get submissions() { return this.state.submissions; }
  get reconEvents() { return this.state.reconEvents; }

  getEmittedReconEvents(): DomainEventEnvelope[] {
    return this.state.getEmittedReconEvents();
  }

  async loadRecon(caseId: string, tenantId = 'tenant-default') {
    return this.state.loadRecon(caseId, tenantId);
  }

  status() {
    return this.worklist.status();
  }

  async ingestRemittance(
    dto: RemittanceIngestDto,
    tenantId = 'tenant-default',
    executionContext?: ReconciliationExecutionContext,
  ): Promise<RemittanceIngestResponseDto> {
    return this.execution.ingestRemittance(dto, tenantId, executionContext);
  }

  async getRemittanceWorklist(
    tenantId = 'tenant-default',
    query?: RemittanceWorklistQueryDto,
  ): Promise<RemittanceWorklistSummaryDto[]> {
    return this.worklist.getRemittanceWorklist(tenantId, query);
  }

  async getRemittanceDetail(remittanceId: string, tenantId = 'tenant-default') {
    return this.worklist.getRemittanceDetail(remittanceId, tenantId);
  }

  async getRemittanceById(remittanceId: string, tenantId = 'tenant-default') {
    return this.worklist.getRemittanceById(remittanceId, tenantId);
  }

  async getCaseReconciliation(caseId: string, tenantId = 'tenant-default') {
    return this.worklist.getCaseReconciliation(
      caseId,
      tenantId,
      (id, tId) => this.loadRecon(id, tId),
    );
  }

  async rerunReconciliation(
    caseId: string,
    remittanceId?: string,
    tenantId = 'tenant-default',
  ) {
    return this.execution.rerunReconciliation(
      caseId,
      remittanceId,
      tenantId,
      (id, tId) => this.worklist.loadRecon(id, tId),
    );
  }

  async postPayment(
    caseId: string,
    dto: PostPaymentDto,
    tenantId = 'tenant-default',
    reviewerId = 'user-reviewer',
  ): Promise<PostPaymentResponseDto> {
    return this.execution.postPayment(
      caseId,
      dto,
      tenantId,
      reviewerId,
      (id, tId) => this.worklist.loadRecon(id, tId),
    );
  }

  async flagVariance(
    caseId: string,
    dto: FlagVarianceDto,
    tenantId = 'tenant-default',
    reviewerId = 'user-reviewer',
  ): Promise<FlagVarianceResponseDto> {
    return this.varianceManager.flagVariance(
      caseId,
      dto,
      tenantId,
      reviewerId,
      (id, tId) => this.worklist.loadRecon(id, tId),
    );
  }

  async resolveVariance(
    varianceId: string,
    dto: ResolveVarianceDto,
    tenantId = 'tenant-default',
    actorId = 'user-reviewer',
  ): Promise<ResolveVarianceResponseDto> {
    return this.varianceManager.resolveVariance(varianceId, dto, tenantId, actorId);
  }

  async resolveVarianceForCase(
    caseId: string,
    dto: ResolveVarianceDto & Record<string, unknown>,
    tenantId = 'tenant-default',
    actorId = 'user-reviewer',
  ) {
    return this.varianceManager.resolveVarianceForCase(
      caseId,
      dto,
      tenantId,
      actorId,
      (id, tId) => this.worklist.loadRecon(id, tId),
    );
  }

  async listVariances(tenantId: string) {
    return this.varianceManager.listVariances(tenantId);
  }

  async getExceptions(caseId: string, tenantId = 'tenant-default') {
    return this.exceptionResolution.getExceptions(caseId, tenantId);
  }

  async resolveException(
    caseId: string,
    exceptionId: string,
    dto: ResolveExceptionDto,
    tenantId = 'tenant-default',
    actorId = 'user-investigator',
  ): Promise<ResolveExceptionResponseDto> {
    return this.exceptionResolution.resolveException(
      caseId,
      exceptionId,
      dto,
      tenantId,
      actorId,
    );
  }

  async reviewAgentDecision(
    caseId: string,
    dto: ReviewAgentDecisionDto,
    tenantId = 'tenant-default',
    reviewerId = 'user-reviewer',
  ) {
    return this.review.reviewAgentDecision(
      caseId,
      dto,
      tenantId,
      reviewerId,
      (id, tId) => this.loadRecon(id, tId),
    );
  }

  async reviewCrossEraSuggestion(
    caseId: string,
    dto: ReviewCrossEraSuggestionDto,
    tenantId = 'tenant-default',
    reviewerId = 'user-reviewer',
  ) {
    return this.review.reviewCrossEraSuggestion(
      caseId,
      dto,
      tenantId,
      reviewerId,
      (id, tId) => this.loadRecon(id, tId),
    );
  }

  listTrustCells(tenantId: string) {
    return this.review.listTrustCells(tenantId);
  }

  listDivergences(tenantId: string, status?: string) {
    return this.review.listDivergences(tenantId, status);
  }

  getDivergence(tenantId: string, id: string) {
    return this.review.getDivergence(tenantId, id);
  }

  resolveDivergence(
    tenantId: string,
    id: string,
    body: { category: string; notes: string },
    resolvedBy: string,
  ) {
    return this.review.resolveDivergence(tenantId, id, body, resolvedBy);
  }

  listLearningEvents(tenantId: string, limit?: number) {
    return this.review.listLearningEvents(tenantId, limit);
  }

  async resolveAgentMode(
    tenantId: string,
    payerId: string,
    executionContext?: ReconciliationExecutionContext,
  ): Promise<AgentMode> {
    return this.execution.resolveAgentMode(tenantId, payerId, executionContext);
  }
}
