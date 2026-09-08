import { BadRequestException, Injectable, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { randomUUID } from 'crypto';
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
import { isDemoRunEnabled } from '../demo_run/demo-run.constants';
import { isDivergenceCategory } from './divergence-categories';
import {
  CaseReference,
  ClaimSubmissionReference,
  ReconciliationEntity,
  ReconExceptionEntity,
  RemitLineEntity,
  RemittanceEntity,
  VarianceEntity,
  toMoney,
  toCodeableValue,
} from './entities/reconciliation.types';
import {
  AgentMode,
  AdjustmentMatchResult,
  InvestigationStatus,
  PaymentStatus,
  ReconExceptionKind,
  ReconExceptionResolutionKind,
  ReconExceptionStatus,
  ReconStatus,
  ReconciliationPaymentStatus,
  RemitLineStatus,
  SubmissionStatus,
  VarianceReasonCode,
  VarianceStatus,
} from './enums';
import {
  ReconInvalidStateTransitionError,
  ReconValidationFailedError,
} from './errors/recon.errors';
import { coerceResolutionKind, coerceVarianceReasonCode } from './compat';
import { ExceptionGateService } from './services/exception-gate.service';
import { DenialsService } from '../denials/denials.service';
import { PaymentPostingService } from './services/payment-posting.service';
import { ReconciliationAgent } from './services/reconciliation-agent';
import { RemittanceIngestService } from './services/remittance-ingest.service';
import { VarianceService, FlagVarianceResult } from './services/variance.service';
import { GraduationService } from './services/graduation.service';
import { ReversalNettingService } from './services/reversal-netting.service';
import {
  CrossEraMatcherService,
  CrossEraMatchApplication,
} from './services/cross-era-matcher.service';
import { RemittanceAdjustmentLedgerService } from './services/remittance-adjustment-ledger.service';
import { OverpaymentCaseService } from './services/overpayment-case.service';
import { PlbAllocationService } from './services/plb-allocation.service';
import { CrossEraSuggestionService } from './services/cross-era-suggestion.service';
import { ReviewCrossEraSuggestionDto } from './dto/review-cross-era.dto';
import { toAgentRecommendation, ASSIST_CONFIDENCE_FLOOR } from './services/agent-recommendation.serializer';
import { formatExceptionForApi } from './services/exception-api.serializer';
import {
  DomainEventEnvelope,
  DomainEventName,
  makeDomainEvent,
} from '../../common/contracts/domain-events';
import { maybeBedrockExplain } from './services/recon-bedrock-explain';
import { publishPaymentReconciliationFhir } from './services/recon-fhir-payment-publish';
import { ReconciliationRepository } from './reconciliation.repository';
import { isUuid } from '../../common/tenancy/tenant-context';
import {
  agentOutputToApiFields,
  eraMetaFromRemittance,
} from './services/recon-agent-payload';
import {
  deriveReconNextAction,
  mapAppealStatusToWorklist,
} from './services/derive-recon-next-action';
import {
  isDemoReconciliationExecutionContext,
  ReconciliationExecutionContext,
} from './reconciliation-execution-context';

/**
 * Reconciliation Domain Facade Service:
 * Coordinates domain services and manages in-memory/repository state during the skeleton phase.
 */
@Injectable()
export class ReconciliationService {
  private readonly logger = new Logger(ReconciliationService.name);

  // ponytail: process-local Maps — single-instance skeleton; upgrade → Prisma-only when canPersist
  private readonly remittances = new Map<string, RemittanceEntity>();
  private readonly reconciliations = new Map<string, ReconciliationEntity>();
  private readonly variances = new Map<string, VarianceEntity>();
  private readonly exceptions = new Map<string, ReconExceptionEntity>();
  private readonly cases = new Map<string, CaseReference>();
  private readonly submissions = new Map<string, ClaimSubmissionReference>();
  private readonly txRefs = new Set<string>();
  private readonly audits: Record<string, unknown>[] = [];
  private readonly reconEvents: DomainEventEnvelope[] = [];
  /** Populated during worklist load — variance id → persisted DenialCase id. */
  private readonly denialCaseByVarianceId = new Map<string, string>();
  /** Populated during worklist load — variance id → denial/appeal status for worklist. */
  private readonly denialMetaByVarianceId = new Map<
    string,
    { denialStatus: string | null; appealStatus: string | null }
  >();
  /** WP-85 — routed variance where ensureDenialForVariance failed (surfaced on worklist). */
  private readonly denialMaterializationFailed = new Map<string, string>();

  constructor(
    private readonly agent: ReconciliationAgent,
    private readonly ingestService: RemittanceIngestService,
    private readonly exceptionGate: ExceptionGateService,
    private readonly paymentPosting: PaymentPostingService,
    private readonly varianceService: VarianceService,
    private readonly denialsService: DenialsService,
    private readonly repo: ReconciliationRepository,
    private readonly graduation: GraduationService,
    private readonly reversalNetting: ReversalNettingService,
    private readonly crossEraMatcher: CrossEraMatcherService,
    private readonly adjustmentLedger: RemittanceAdjustmentLedgerService,
    private readonly overpaymentCase: OverpaymentCaseService,
    private readonly plbAllocation: PlbAllocationService,
    private readonly crossEraSuggestion: CrossEraSuggestionService,
  ) {}

  /**
   * Prisma-only fail-closed in production (or RECON_REQUIRE_PRISMA=true).
   * Jest/test keeps Map-only writes when !canPersist.
   */
  private assertPersistAllowed(tenantId: string): boolean {
    const ok = this.repo.canPersist(tenantId);
    if (
      !ok &&
      (process.env.NODE_ENV === 'production' ||
        process.env.RECON_REQUIRE_PRISMA === 'true')
    ) {
      throw new ServiceUnavailableException(
        'Reconciliation persistence unavailable (Prisma required).',
      );
    }
    return ok;
  }

  private countOpenExceptions(reconciliationId: string): number {
    return this.exceptionsForRecon(reconciliationId).filter(
      (e) => e.status === ReconExceptionStatus.OPEN,
    ).length;
  }

  /** Net reversal/replacement pairs; PLB + cross-ERA links (auto or pending review). */
  private prepareRemittanceLinesForAgent(
    remittance: RemittanceEntity,
    tenantId: string,
    caseRef: CaseReference,
    options: {
      transactionReference?: string | null;
      mode: AgentMode;
      reconciliation: ReconciliationEntity;
    },
  ): RemittanceEntity {
    const netted = this.reversalNetting.netReversalReplacementLines(remittance.lines ?? []);
    const billedActivityIds = new Set(
      (caseRef.serviceLines ?? []).map((s) => String(s.activityId).trim()).filter(Boolean),
    );

    const plbApps = this.plbAllocation.allocate({
      tenantId,
      claimId: caseRef.caseRef,
      remittanceId: remittance.id,
      plbAdjustments: remittance.plbAdjustments ?? [],
    });
    this.applyCrossEraApplications(tenantId, caseRef.caseRef, plbApps);

    const autonomous = options.mode === AgentMode.AUTONOMOUS;
    if (autonomous) {
      const crossEra = this.crossEraMatcher.applyOnIngest({
        tenantId,
        claimId: caseRef.caseRef,
        remittanceId: remittance.id,
        transactionReference: options.transactionReference,
        lines: netted,
        billedActivityIds,
      });
      this.applyCrossEraApplications(tenantId, caseRef.caseRef, crossEra.applications);
      return { ...remittance, lines: crossEra.lines };
    }

    const proposed = this.crossEraMatcher.proposeOnIngest({
      tenantId,
      claimId: caseRef.caseRef,
      remittanceId: remittance.id,
      lines: netted,
      billedActivityIds,
    });
    if (proposed.proposals.length > 0) {
      const pending = this.crossEraSuggestion.storePending(
        options.reconciliation.id,
        proposed.proposals,
      );
      options.reconciliation.pendingCrossEraMatches = [
        ...(options.reconciliation.pendingCrossEraMatches ?? []),
        ...pending,
      ];
      this.reconciliations.set(options.reconciliation.id, options.reconciliation);
    }
    return { ...remittance, lines: proposed.lines };
  }

  private applyCrossEraApplications(
    tenantId: string,
    claimId: string,
    applications: CrossEraMatchApplication[],
  ): void {
    for (const app of applications) {
      const expectation = this.adjustmentLedger.findById(app.expectationId);
      if (!expectation) continue;

      if (app.matchResult === AdjustmentMatchResult.DEDUCTION) {
        this.overpaymentCase.closeOnRecoupment(expectation.id, app.paymentAed, 'offset');
        this.emitReconEvent('reconciliation.adjustment.matched', tenantId, {
          claimId,
          expectationId: app.expectationId,
          matchResult: app.matchResult,
          paymentAed: app.paymentAed,
          remitLineId: app.remitLineId,
          kind: 'overpayment_recoupment',
        });
        continue;
      }

      if (!expectation.varianceId) continue;
      const variance = this.variances.get(expectation.varianceId);
      if (!variance) continue;

      const increment = Math.round(Math.abs(app.paymentAed) * 100) / 100;
      const resolvedAed = Math.round(((variance.resolvedAed ?? 0) + increment) * 100) / 100;
      variance.resolvedAed = resolvedAed;
      variance.updatedAt = new Date();

      if (
        app.matchResult === AdjustmentMatchResult.EXACT ||
        expectation.remainingAed <= 0
      ) {
        variance.status = VarianceStatus.RECOVERED;
        variance.resolvedAt = new Date();
      }

      this.variances.set(variance.id, variance);
      if (this.repo.canPersist(tenantId) && isUuid(variance.id)) {
        void this.repo.upsertVariance(tenantId, variance);
      }

      this.emitReconEvent('reconciliation.adjustment.matched', tenantId, {
        claimId,
        expectationId: app.expectationId,
        varianceId: variance.id,
        matchResult: app.matchResult,
        paymentAed: app.paymentAed,
        remitLineId: app.remitLineId,
      });
    }
  }

  private detectOverpaymentAfterAgent(
    tenantId: string,
    recon: ReconciliationEntity,
    remittance: RemittanceEntity,
  ): void {
    this.overpaymentCase.detectAndOpenCases({
      tenantId,
      claimId: recon.claimId,
      reconciliationId: recon.id,
      remittanceId: remittance.id,
      lines: remittance.lines ?? [],
    });
  }

  private exceptionsForRecon(reconciliationId: string): ReconExceptionEntity[] {
    return Array.from(this.exceptions.values()).filter(
      (e) => e.reconciliationId === reconciliationId,
    );
  }

  /** Exposed for contract tests. */
  getEmittedReconEvents(): DomainEventEnvelope[] {
    return [...this.reconEvents];
  }

  private emitReconEvent(
    name: DomainEventName,
    tenantId: string,
    payload: Record<string, unknown>,
    meta?: { correlationId?: string },
  ): void {
    const event = makeDomainEvent(name, tenantId, payload, meta);
    this.reconEvents.push(event);
    this.logger.debug(`recon domain event ${name} tenant=${tenantId}`);
  }

  /** ponytail: materiality tolerance removed — only variance === 0 is MATCHED (WP-81). */
  private async resolveMaterialityTolerance(_tenantId: string): Promise<number> {
    return 0;
  }

  private lineOutcomesFromRemit(remitLines: RemitLineEntity[] | undefined) {
    return (remitLines ?? []).map((l) => ({
      id: `RECON-LINE-${l.activityId}`,
      outcome: l.status,
    }));
  }

  private buildAgentRecommendationForRecon(
    recon: ReconciliationEntity,
    remitLines: RemitLineEntity[] | undefined,
    mode?: AgentMode,
  ) {
    const confPct =
      (recon.confidence ?? 0) <= 1
        ? (recon.confidence ?? 0) * 100
        : (recon.confidence ?? 0);
    return toAgentRecommendation({
      decision: recon.decision,
      confidence: recon.confidence,
      explanation: recon.explanation,
      recommendedAction: recon.recommendedAction,
      citedRuleIds: recon.citedRuleIds,
      riskFlags: recon.riskFlags,
      mode,
      lineOutcomes: this.lineOutcomesFromRemit(remitLines),
      requiresReview:
        mode === AgentMode.ASSIST && confPct < ASSIST_CONFIDENCE_FLOOR,
    });
  }

  private formatExceptionsForCase(recon: ReconciliationEntity) {
    const remittance = recon.remittanceId ? this.remittances.get(recon.remittanceId) : null;
    const caseRef = this.cases.get(recon.caseId);
    return this.exceptionsForRecon(recon.id).map((exc) =>
      formatExceptionForApi(exc, {
        caseRef,
        remitLines: remittance?.lines,
      }),
    );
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
    executionContext?: ReconciliationExecutionContext,
  ): Promise<RemittanceIngestResponseDto> {
    const claimRef =
      dto.claimRef ?? dto.claim_ref ?? dto.claim_id ?? 'UNKNOWN-CLAIM';
    const idPayer = dto.idPayer ?? dto.id_payer ?? 'INS026';
    const transactionReference =
      dto.transactionReference ?? dto.transaction_reference;
    const lines = dto.lines ?? [];
    const submittedActivities = dto.submittedActivities ?? dto.submitted_activities ?? [];
    const persist = this.assertPersistAllowed(tenantId);
    const allowSynthetic =
      dto.allowSyntheticClaim === true ||
      dto.allow_synthetic_claim === true ||
      process.env.RECON_ALLOW_SYNTHETIC_SPINE === 'true';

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

    // Agent input from real ACK'd claim (docs/reconciliation_agent_input.json). Synthetic only for ops smoke.
    let spine = null as Awaited<ReturnType<ReconciliationRepository['ensureSpine']>> | null;
    if (persist) {
      spine = await this.repo.findAcknowledgedSpine(tenantId, claimRef);
      if (!spine && allowSynthetic) {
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
      } else if (!spine) {
        throw new BadRequestException(
          `No ACKNOWLEDGED claim submission for "${claimRef}". ` +
            `Submit+ACK via Claim Submission first, or pass allowSyntheticClaim=true for ops smoke.`,
        );
      }
    }

    let submission = this.submissions.get(claimRef);
    if (spine) {
      submission = this.repo.toSubmission(spine, claimRef);
      this.submissions.set(claimRef, submission);
    } else if (!submission) {
      if (!allowSynthetic) {
        throw new BadRequestException(
          `No ACKNOWLEDGED claim for "${claimRef}" in tenant memory. ` +
            `Pass allowSyntheticClaim=true for unit/smoke synthetic ACK spine.`,
        );
      }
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

    // 2. Parse ERA (WP-79 quarantine)
    const ingestResult = this.ingestService.ingest(dto, {
      tenantId,
      claimSubmission: submission,
      allowReplay: dto.allowReplay ?? dto.allow_replay,
      existingTransactionReferences: existingTxRefs,
    });

    if (transactionReference) {
      this.txRefs.add(transactionReference);
    }

    // Attach claim submission FK for Prisma Remittance
    ingestResult.remittance.claimSubmissionId = submission.id;
    if (!isUuid(ingestResult.remittance.claimSubmissionId) && spine) {
      ingestResult.remittance.claimSubmissionId = spine.claimSubmissionId;
    }

    // 3. Save ERA first (docs: store remittance, then strip from DB into agent input)
    let remittanceForAgent = ingestResult.remittance;
    remittanceForAgent.eraMeta = eraMetaFromRemittance(
      remittanceForAgent,
      ingestResult.quarantinedErrors,
    );
    if (persist) {
      remittanceForAgent = await this.repo.saveRemittanceArrival(
        tenantId,
        remittanceForAgent,
        ingestResult.quarantinedErrors,
      );
    }
    this.remittances.set(remittanceForAgent.id, remittanceForAgent);

    const mode = await this.resolveAgentMode(
      tenantId,
      submission.payerId,
      executionContext,
    );
    const forceApply =
      dto.forceApplySideEffects === true || dto.force_apply_side_effects === true;
    remittanceForAgent = this.prepareRemittanceLinesForAgent(
      remittanceForAgent,
      tenantId,
      caseRef!,
      {
        transactionReference,
        mode,
        reconciliation: ingestResult.reconciliation,
      },
    );
    this.remittances.set(remittanceForAgent.id, remittanceForAgent);

    // 4. Agent: build input from saved ERA + ACK claim → evaluate → parse output
    const autonomous = mode === AgentMode.AUTONOMOUS;
    const mutateSideEffects = autonomous || forceApply;
    const existingOpenVariance = this.findOpenVarianceForClaim(tenantId, claimRef);
    const existingOpenVarianceFlag = Boolean(existingOpenVariance);
    const materialityToleranceAed = await this.resolveMaterialityTolerance(tenantId);

    const agentResult = this.agent.executeReconciliation({
      tenantId,
      remittance: remittanceForAgent,
      remitLines: remittanceForAgent.lines ?? [],
      claimSubmission: submission,
      caseRef: caseRef!,
      mode,
      materialityToleranceAed,
      parseErrors:
        remittanceForAgent.eraMeta?.parseErrors ?? ingestResult.quarantinedErrors,
      reconciliation: ingestResult.reconciliation,
      hasOpenVariance: existingOpenVarianceFlag,
      existingOpenVariance,
    });

    // Always keep ERA + decision surface (HITL / shadow comparison)
    this.remittances.set(agentResult.remittance.id, agentResult.remittance);
    this.reconciliations.set(agentResult.reconciliation.id, agentResult.reconciliation);
    for (const ex of agentResult.exceptions) {
      this.exceptions.set(ex.id, ex);
    }

    this.detectOverpaymentAfterAgent(
      tenantId,
      agentResult.reconciliation,
      agentResult.remittance,
    );

    // Operational mutations (variance case + payment axis) — AUTONOMOUS or forced (live lab)
    let variance: VarianceEntity | null = null;
    if (mutateSideEffects && agentResult.variance) {
      variance = agentResult.variance;
      this.variances.set(variance.id, variance);
      caseRef!.paymentStatus = PaymentStatus.PARTIALLY_PAID;
      this.cases.set(caseRef!.id, caseRef!);
    }

    if (persist) {
      const saved = await this.repo.saveIngestGraph({
        tenantId,
        remittance: {
          ...agentResult.remittance,
          eraMeta: remittanceForAgent.eraMeta,
          claimSubmissionId: spine!.claimSubmissionId,
        },
        reconciliation: {
          ...agentResult.reconciliation,
          payerId: spine!.payerId,
          caseId: spine!.caseId,
        },
        exceptions: agentResult.exceptions,
        variance: mutateSideEffects ? variance : null,
        caseRef: caseRef!,
        agentOutput: agentResult.agentOutput,
      });
      if (saved.agentDecisionId) {
        agentResult.reconciliation.agentDecisionId = saved.agentDecisionId;
        this.reconciliations.set(
          agentResult.reconciliation.id,
          agentResult.reconciliation,
        );
      }
      if (mutateSideEffects && variance && isUuid(variance.id)) {
        await this.repo.upsertVariance(tenantId, variance);
      }
    }

    const denialRecord = await this.applyAgentSideEffects({
      autonomous,
      forceApply,
      tenantId,
      agentOutput: agentResult.agentOutput,
      variance,
      caseRef: caseRef!,
      reconciliation: agentResult.reconciliation,
    });

    await this.graduation.writeShadowAfterDecide({
      tenantId,
      caseId: caseRef!.id,
      agentDecision: String(agentResult.agentOutput.decision ?? ''),
      mode,
    });
    await maybeBedrockExplain({
      decision: String(agentResult.agentOutput.decision ?? ''),
      explanation: String(agentResult.agentOutput.explanation ?? ''),
      claimId: claimRef,
    });

    this.emitReconEvent('reconciliation.remittance.ingested', tenantId, {
      remittanceId: agentResult.remittance.id,
      claimId: claimRef,
      caseId: caseRef!.id,
      reconciliationId: agentResult.reconciliation.id,
      mode,
    });

    return {
      status: 'Ingested',
      remittanceId: agentResult.remittance.id,
      claimId: claimRef,
      lineCount: agentResult.lines.length,
      parseErrors:
        ingestResult.quarantinedErrors.length > 0
          ? ingestResult.quarantinedErrors
          : undefined,
      denialRouted: Boolean(denialRecord),
      denialCaseId: denialRecord?.id
        ? String(denialRecord.id)
        : denialRecord?.denial_id
          ? String(denialRecord.denial_id)
          : undefined,
      denialRecord: denialRecord ?? undefined,
      ...agentOutputToApiFields(agentResult.agentOutput),
    };
  }

  private findOpenVarianceForClaim(
    tenantId: string,
    claimRef: string,
  ): VarianceEntity | null {
    return (
      Array.from(this.variances.values()).find(
        (v) =>
          v.tenantId === tenantId &&
          v.status === VarianceStatus.INVESTIGATING &&
          this.reconciliations.get(v.reconciliationId)?.claimId === claimRef,
      ) ?? null
    );
  }

  private findOpenVarianceForRecon(reconciliationId: string): VarianceEntity | null {
    return (
      Array.from(this.variances.values()).find(
        (v) =>
          v.reconciliationId === reconciliationId &&
          v.status === VarianceStatus.INVESTIGATING,
      ) ?? null
    );
  }

  /**
   * Denial handoff + auto-post — AUTONOMOUS only. Logs known gate failures; does not swallow unknowns.
   */
  /**
   * Apply post / variance / denial from agent actions.
   * AUTONOMOUS: called on ingest. ASSIST: called only after human Accept (`forceApply`).
   * SHADOW: never.
   */
  private async applyAgentSideEffects(params: {
    autonomous: boolean;
    forceApply?: boolean;
    tenantId: string;
    agentOutput: {
      actions: {
        shouldPost: boolean;
        varianceCase?: {
          amountAed: number;
          reasonCode: string;
          denialCodeId: string | null;
          reason: string;
        } | null;
        denialHandoff: {
          claimId: string;
          caseId: string;
          payerId: string;
          amountAed: number;
          denialCode: string;
          denialReason: string;
          reasonCode: string;
          remittanceId: string;
        } | null;
      };
    };
    variance: VarianceEntity | null;
    caseRef: CaseReference;
    reconciliation: ReconciliationEntity;
  }): Promise<Record<string, unknown> | null> {
    if (!params.autonomous && !params.forceApply) return null;

    let variance = params.variance;
    const vc = params.agentOutput.actions.varianceCase;
    if (!variance && vc) {
      const now = new Date();
      variance = {
        id: randomUUID(),
        tenantId: params.tenantId,
        reconciliationId: params.reconciliation.id,
        remitLineId: null,
        serviceLineId: null,
        amountAed: vc.amountAed,
        denialCodeId: vc.denialCodeId,
        reason: vc.reason,
        reasonCode: vc.reasonCode as VarianceReasonCode,
        status: VarianceStatus.INVESTIGATING,
        ownerId: null,
        ownerDisplayName: 'system:reconciliation-agent',
        dueAt: new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000),
        resolvedAed: null,
        resolvedAt: null,
        routedToAppeal: false,
        appealId: null,
        createdAt: now,
        updatedAt: now,
      };
      this.variances.set(variance.id, variance);
      params.caseRef.paymentStatus =
        params.reconciliation.paidAed > 0
          ? PaymentStatus.PARTIALLY_PAID
          : PaymentStatus.DENIED;
      this.cases.set(params.caseRef.id, params.caseRef);
      if (this.repo.canPersist(params.tenantId) && isUuid(variance.id)) {
        await this.repo.upsertVariance(params.tenantId, variance);
      }
    }

    let denialRecord: Record<string, unknown> | null = null;
    if (params.agentOutput.actions.denialHandoff && variance) {
      denialRecord = await this.applyDenialHandoff(
        params.tenantId,
        params.agentOutput.actions.denialHandoff,
        variance,
        params.caseRef,
        params.reconciliation,
      );
    }

    if (params.agentOutput.actions.shouldPost && !params.reconciliation.dataIssueFlag) {
      try {
        await this.postPayment(
          params.reconciliation.caseId,
          {
            note: params.forceApply
              ? 'Posted after Assist Accept of reconciliation agent'
              : 'Auto-posted by reconciliation agent (Matched)',
          },
          params.tenantId,
          params.forceApply ? 'assist-accept' : 'recon-agent',
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/Investigation Gate|already posted/i.test(msg)) {
          this.logger.warn(
            `Auto-post skipped for ${params.reconciliation.claimId}: ${msg}`,
          );
        } else {
          this.logger.error(
            `Auto-post failed for ${params.reconciliation.claimId}: ${msg}`,
          );
          throw err;
        }
      }
    }

    return denialRecord;
  }

  private async resolveAgentMode(
    tenantId: string,
    payerId: string,
    executionContext?: ReconciliationExecutionContext,
  ): Promise<AgentMode> {
    if (
      isDemoReconciliationExecutionContext(executionContext) &&
      isDemoRunEnabled()
    ) {
      return AgentMode.AUTONOMOUS;
    }
    return this.graduation.resolveAgentMode(tenantId, payerId);
  }

  private async applyDenialHandoff(
    tenantId: string,
    handoff: {
      claimId: string;
      caseId: string;
      payerId: string;
      amountAed: number;
      denialCode: string;
      denialReason: string;
      reasonCode: string;
      remittanceId: string;
    },
    variance: VarianceEntity,
    caseRef: CaseReference,
    recon: ReconciliationEntity,
  ): Promise<Record<string, unknown>> {
    if (this.repo.canPersist(tenantId) && isUuid(variance.id)) {
      try {
        const denial = await this.repo.withTenantDb(tenantId, async (db) => {
          await this.repo.upsertVarianceOnDb(db, tenantId, variance);
          return this.denialsService.createDenialFromVariance(variance.id, tenantId, db);
        });
        variance.routedToAppeal = true;
        variance.appealId =
          (denial as { appeals?: { id: string }[] }).appeals?.[0]?.id ?? variance.appealId;
        this.variances.set(variance.id, variance);
        await this.repo.upsertVariance(tenantId, variance);
        return {
          id: denial.id,
          claimId: denial.claimId,
          denialCode: denial.denialCodeId,
          amountAed: Number(denial.amountAed),
          status: denial.status,
        };
      } catch (err) {
        this.logger.warn(
          `createDenialFromVariance failed for ${variance.id}; falling back to ingestReconHandoff: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    const d = await this.denialsService.ingestReconHandoff({
      ...handoff,
      tenantId,
      varianceId: variance.id,
      patientName: caseRef.patientName ?? '—',
      payerName: caseRef.payerName ?? recon.payerId,
    });
    variance.routedToAppeal = true;
    // d.id may be an ephemeral echo id — must NOT be written to variance.appeal_id (FK → appeal).
    this.variances.set(variance.id, variance);
    return d as unknown as Record<string, unknown>;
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
      await this.materializeRoutedDenials(tenantId, ctx.variances);
      return this.attachWorklistContext(tenantId, ctx.remittances, query);
    }

    let list = Array.from(this.remittances.values()).filter(
      (r) =>
        !tenantId ||
        tenantId === 'tenant-default' ||
        r.tenantId === tenantId ||
        r.tenantId === 'tenant-default',
    );
    // Never fall open to other tenants when the filter matches nothing
    return this.attachWorklistContext(tenantId, list, query);
  }

  /**
   * Spec GET /v1/remittances/{remittanceId}
   */
  async getRemittanceDetail(remittanceId: string, tenantId = 'tenant-default') {
    const rem = await this.getRemittanceById(remittanceId, tenantId);
    const rows = await this.attachWorklistContext(tenantId, [rem]);
    const row = rows[0];
    if (!row) {
      throw new NotFoundException(`Remittance ${remittanceId} not found.`);
    }
    return {
      ...row,
      lines: (rem.lines ?? []).map((l) => ({
        id: l.id,
        activity_id: l.activityId,
        code: l.code,
        cpt_code: l.code,
        billed_amount: l.netAed,
        paid_amount: l.paymentAmountAed,
        variance: l.varianceAed ?? Math.round((l.netAed - l.paymentAmountAed) * 100) / 100,
        denial_code: l.denialCodeId ?? '',
        line_status: l.status,
        status: l.status,
      })),
    };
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
    const mode = await this.resolveAgentMode(tenantId, recon.payerId);
    return this.formatReconDetail(recon, mode);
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

  private findVarianceForClaim(recon: ReconciliationEntity): VarianceEntity | undefined {
    const direct = Array.from(this.variances.values()).find(
      (v) => v.reconciliationId === recon.id,
    );
    if (direct) return direct;
    return Array.from(this.variances.values()).find((v) => {
      const linked = this.reconciliations.get(v.reconciliationId);
      return linked?.claimId === recon.claimId && linked?.tenantId === recon.tenantId;
    });
  }

  private formatReconDetail(recon: ReconciliationEntity, mode?: AgentMode) {

    const remittance = recon.remittanceId ? this.remittances.get(recon.remittanceId) : null;
    const remitLines = remittance?.lines ?? [];
    const caseRef = this.cases.get(recon.caseId);
    const varianceCase = this.findVarianceForClaim(recon);
    const exceptions = this.formatExceptionsForCase(recon);

    // --- Canonical ReconciliationPaymentStatus (recon-arch.txt §4.10) ---
    const paymentStatus = ((): ReconciliationPaymentStatus => {
      if (recon.status === ReconStatus.MATCHED) return ReconciliationPaymentStatus.RECONCILED;
      if (
        recon.status === ReconStatus.UNDERPAID ||
        recon.status === ReconStatus.SHORT_PAID
      ) return ReconciliationPaymentStatus.UNDERPAID;
      if (recon.status === ReconStatus.UNMATCHED) return ReconciliationPaymentStatus.RECONCILIATION_FAILED;
      if (!recon.postedAt) return ReconciliationPaymentStatus.AWAITING;
      return ReconciliationPaymentStatus.AWAITING;
    })();

    // --- Canonical ReconciliationLine[] (recon-arch.txt ReconciliationLine) ---
    const lines = remitLines.map((l) => {
      const varianceAed = l.varianceAed ?? Math.round((l.netAed - l.paymentAmountAed) * 100) / 100;
      return {
        id: l.id,
        serviceLineId: l.serviceLineId ?? null,
        remitLineId: l.id,
        activityCode: toCodeableValue(l.code, l.type ?? null, 'DHA-SERVICE'),
        billed: toMoney(l.netAed),
        paid: toMoney(l.paymentAmountAed),
        variance: toMoney(varianceAed),
        status: l.status,
        denialCode: l.denialCodeId
          ? toCodeableValue(l.denialCodeId, l.adjustmentReason ?? null, 'DHA-DENIAL')
          : null,
        denialReason: l.adjustmentReason ?? (l.denialCodeId ? `Denial ${l.denialCodeId}` : null),
        routedToAppeal: varianceCase?.routedToAppeal ?? false,
        // Legacy flat fields retained for FE backward-compat (non-spec, additive)
        activity_id: l.activityId,
        code: l.code,
        cpt_code: l.code,
        billed_amount: l.netAed,
        paid_amount: l.paymentAmountAed,
        denial_code: l.denialCodeId ?? '',
        adjustment_reason: l.adjustmentReason ?? '',
        line_status: l.status,
      };
    });

    const agentRecommendation = this.buildAgentRecommendationForRecon(recon, remitLines, mode);

    // --- Canonical Reconciliation wire object (recon-arch.txt) ---
    return {
      // Spec-required fields
      id: recon.id,
      caseId: recon.caseId,
      status: paymentStatus,
      remittanceId: recon.remittanceId ?? null,
      totalBilled: toMoney(recon.billedAed),
      totalPaid: toMoney(recon.paidAed),
      totalVariance: toMoney(recon.varianceAed),
      lines,
      paymentReference: remittance?.paymentReference ?? null,
      settlementDate: remittance?.dateSettlement
        ? remittance.dateSettlement instanceof Date
          ? remittance.dateSettlement.toISOString().slice(0, 10)
          : String(remittance.dateSettlement).slice(0, 10)
        : null,
      postedAt: recon.postedAt?.toISOString() ?? null,
      audit: {
        createdAt: recon.createdAt instanceof Date ? recon.createdAt.toISOString() : new Date().toISOString(),
        updatedAt: recon.updatedAt instanceof Date ? recon.updatedAt.toISOString() : new Date().toISOString(),
      },
      // Additional context fields (non-spec, backward-compat)
      remittance_number: remittance?.paymentReference ?? `REC-${recon.id}`,
      /** FE claimPk / route key — must be case UUID (worklist claim_id), not claim number. */
      claim_id: recon.caseId,
      claim_number: recon.claimId,
      claim_ref: recon.claimId,
      case_id: recon.caseId,
      patient_name: caseRef?.patientName ?? '—',
      payer_name: caseRef?.payerName ?? '—',
      billed_amount: recon.billedAed,
      paid_amount: recon.paidAed,
      variance_amount: recon.varianceAed,
      remittance,
      exceptions,
      decision: recon.decision ?? null,
      confidence: recon.confidence ?? null,
      recommended_action: recon.recommendedAction ?? null,
      recommendedAction: recon.recommendedAction ?? null,
      explanation: recon.explanation ?? null,
      cited_rule_ids: recon.citedRuleIds ?? [],
      citedRuleIds: recon.citedRuleIds ?? [],
      human_review_status: recon.humanReviewStatus ?? null,
      agent_decision_id: recon.agentDecisionId ?? null,
      agentRecommendation,
      agent_recommendation: agentRecommendation,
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
            owner: varianceCase.ownerDisplayName ?? varianceCase.ownerId,
            due_at: varianceCase.dueAt?.toISOString() ?? null,
            resolved_aed: varianceCase.resolvedAed,
            routed_to_appeal: varianceCase.routedToAppeal,
            appeal_id: varianceCase.appealId,
            created_at: varianceCase.createdAt?.toISOString() ?? new Date().toISOString(),
          }
        : null,
      investigationStatus: recon.investigationStatus,
      data_issue_flag: Boolean(recon.dataIssueFlag),
      dataIssueFlag: Boolean(recon.dataIssueFlag),
      data_issue_notes: recon.dataIssueNotes ?? null,
      adjustment_expectations: this.adjustmentLedger
        .listForClaim(recon.tenantId, recon.claimId)
        .map((e) => ({
          id: e.id,
          activity_id: e.activityId,
          expected_aed: e.expectedAed,
          remaining_aed: e.remainingAed,
          recovered_aed: e.recoveredAed,
          status: e.status,
          variance_id: e.varianceId,
          kind: e.kind,
        })),
      pending_cross_era_matches: this.crossEraSuggestion
        .listPendingForRecon(recon.id)
        .map((s) => ({
          id: s.id,
          remittance_id: s.remittanceId,
          remit_line_id: s.remitLineId,
          expectation_id: s.expectationId,
          activity_id: s.activityId,
          payment_aed: s.paymentAed,
          match_result: s.matchResult,
          status: s.status,
        })),
      pendingCrossEraMatches: this.crossEraSuggestion.listPendingForRecon(recon.id),
      overpayment_cases: this.overpaymentCase.listForClaim(recon.tenantId, recon.claimId).map(
        (c) => ({
          id: c.id,
          activity_id: c.activityId,
          overpayment_aed: c.overpaymentAed,
          recovered_aed: c.recoveredAed,
          status: c.status,
        }),
      ),
      plb_adjustments: remittance?.plbAdjustments ?? [],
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

    const mode = await this.resolveAgentMode(tenantId, recon.payerId);
    const autonomous = mode === AgentMode.AUTONOMOUS;
    const existingOpenVariance = this.findOpenVarianceForRecon(recon.id);
    const existingExceptions = this.exceptionsForRecon(recon.id);
    const materialityToleranceAed = await this.resolveMaterialityTolerance(tenantId);

    if (this.repo.canPersist(tenantId)) {
      // Prefer remittance reloaded from DB (same path as ingest)
      const fromDb = remittance.id
        ? await this.repo.getRemittance(tenantId, remittance.id)
        : null;
      const remittanceForAgent = fromDb ?? remittance;
      const agentResult = this.agent.executeReconciliation({
        tenantId,
        remittance: remittanceForAgent,
        remitLines: remittanceForAgent.lines ?? [],
        claimSubmission: submission,
        caseRef,
        mode,
        materialityToleranceAed,
        reconciliation: recon,
        hasOpenVariance: Boolean(existingOpenVariance),
        existingOpenVariance,
        existingExceptions,
        parseErrors: remittanceForAgent.eraMeta?.parseErrors,
      });

      this.remittances.set(agentResult.remittance.id, agentResult.remittance);
      this.reconciliations.set(agentResult.reconciliation.id, agentResult.reconciliation);
      for (const ex of agentResult.exceptions) {
        this.exceptions.set(ex.id, ex);
      }

      let variance: VarianceEntity | null = null;
      if (autonomous && agentResult.variance) {
        variance = agentResult.variance;
        this.variances.set(variance.id, variance);
      }

      const saved = await this.repo.saveIngestGraph({
        tenantId,
        remittance: agentResult.remittance,
        reconciliation: agentResult.reconciliation,
        exceptions: agentResult.exceptions,
        variance: autonomous ? variance : null,
        caseRef,
        agentOutput: agentResult.agentOutput,
      });
      if (saved.agentDecisionId) {
        agentResult.reconciliation.agentDecisionId = saved.agentDecisionId;
      }

      await this.applyAgentSideEffects({
        autonomous,
        tenantId,
        agentOutput: agentResult.agentOutput,
        variance,
        caseRef,
        reconciliation: agentResult.reconciliation,
      });

      return {
        status: 'ok',
        claimId: recon.claimId,
        reconciliationId: agentResult.reconciliation.id,
        varianceAed: agentResult.reconciliation.varianceAed,
        reconciliationStatus: agentResult.reconciliation.status,
        ...agentOutputToApiFields(agentResult.agentOutput),
      };
    }

    const agentResult = this.agent.executeReconciliation({
      tenantId,
      remittance,
      remitLines: remittance.lines ?? [],
      claimSubmission: submission,
      caseRef,
      mode,
      materialityToleranceAed,
      reconciliation: recon,
      hasOpenVariance: Boolean(existingOpenVariance),
      existingOpenVariance,
      existingExceptions,
      parseErrors: remittance.eraMeta?.parseErrors,
    });

    this.remittances.set(agentResult.remittance.id, agentResult.remittance);
    this.reconciliations.set(agentResult.reconciliation.id, agentResult.reconciliation);
    for (const ex of agentResult.exceptions) {
      this.exceptions.set(ex.id, ex);
    }

    let variance: VarianceEntity | null = null;
    if (autonomous && agentResult.variance) {
      variance = agentResult.variance;
      this.variances.set(variance.id, variance);
    }

    await this.applyAgentSideEffects({
      autonomous,
      tenantId,
      agentOutput: agentResult.agentOutput,
      variance,
      caseRef,
      reconciliation: agentResult.reconciliation,
    });

    return {
      status: 'ok',
      claimId: recon.claimId,
      reconciliationId: agentResult.reconciliation.id,
      varianceAed: agentResult.reconciliation.varianceAed,
      reconciliationStatus: agentResult.reconciliation.status,
      ...agentOutputToApiFields(agentResult.agentOutput),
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
      openExceptionCount: this.countOpenExceptions(recon.id),
    });

    this.reconciliations.set(recon.id, result.updatedReconciliation);
    this.cases.set(caseRef.id, result.updatedCase);
    this.audits.push(result.auditPayload);

    this.emitReconEvent('reconciliation.payment.posted', tenantId, {
      reconciliationId: recon.id,
      claimId: recon.claimId,
      caseId: recon.caseId,
      postedAt: result.postedAt.toISOString(),
      paidAed: result.updatedReconciliation.paidAed,
    });

    if (this.assertPersistAllowed(tenantId)) {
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

    const fhir = publishPaymentReconciliationFhir({
      tenantId,
      claimId: recon.claimId,
      reconciliationId: recon.id,
      postedAt: result.postedAt,
      paidAed: result.updatedReconciliation.paidAed,
    });

    return {
      claim_status: 'Paid',
      payment_status: 'Paid',
      posted_at: result.postedAt.toISOString(),
      reconciliation_id: recon.id,
      paymentStatus: result.newPaymentStatus,
      postedAt: result.postedAt.toISOString(),
      reconciliationId: recon.id,
      claimId: recon.claimId,
      fhirPaymentReconciliation: fhir as unknown as Record<string, unknown>,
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
    const dueDate = dto.dueDate ?? dto.due_date;

    const result = this.varianceService.flagVariance({
      reconciliation: recon,
      remitLines,
      caseRef,
      reviewerId,
      reasonCode,
      reasoning,
      ownerId: dto.ownerId,
      ownerDisplayName: dto.ownerName ?? dto.owner_name,
      dueDate,
      existingOpenVariance,
      openExceptionCount: this.countOpenExceptions(recon.id),
    });

    this.variances.set(result.variance.id, result.variance);
    this.cases.set(caseRef.id, result.updatedCase);
    this.audits.push(result.auditPayload);

    this.emitReconEvent('reconciliation.variance.flagged', tenantId, {
      varianceId: result.variance.id,
      reconciliationId: recon.id,
      claimId: recon.claimId,
      amountAed: result.variance.amountAed,
      routedToAppeal: result.variance.routedToAppeal,
    });
    if (result.variance.routedToAppeal) {
      this.emitReconEvent('variance.routed_to_appeal', tenantId, {
        varianceId: result.variance.id,
        claimId: recon.claimId,
      });
    } else {
      this.emitReconEvent('variance.investigation_opened', tenantId, {
        varianceId: result.variance.id,
        claimId: recon.claimId,
      });
    }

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
        owner: result.variance.ownerDisplayName ?? result.variance.ownerId,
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
      const denialCaseId = await this.ensureDenialForVariance(tenantId, result.variance);
      if (denialCaseId) {
        const serialized = this.denialsService.serializeDenial(
          await this.denialsService.getById(denialCaseId),
        );
        payload.denial = serialized.fe_case;
        payload.appeal_id = serialized.fe_case.appeal_id;
        payload.appealId = serialized.fe_case.appeal_id;
        payload.denial_routed = true;
      } else if (!this.repo.canPersist(tenantId)) {
        const handoffDenial = (await this.denialsService.ingestReconHandoff({
          claimId: recon.claimId,
          caseId: recon.caseId,
          payerId: recon.payerId,
          amountAed: result.variance.amountAed,
          denialCode: result.variance.denialCodeId ?? 'PRCE-002',
          denialReason: result.variance.reason ?? 'Disputed shortfall',
          reasonCode: String(result.variance.reasonCode),
          remittanceId: remittance?.id ?? '',
          tenantId,
          varianceId: result.variance.id,
          patientName: caseRef.patientName ?? '—',
          payerName: caseRef.payerName ?? recon.payerId,
        })) as unknown as Record<string, unknown>;
        payload.denial = {
          id: handoffDenial.denial_number ?? handoffDenial.id,
          denial_id: handoffDenial.denial_id ?? handoffDenial.id,
          denial_number: handoffDenial.denial_number,
          claimId: handoffDenial.claimId,
          patientName: handoffDenial.patientName,
          payer: handoffDenial.payer,
          amountAed: handoffDenial.amountAed,
          denialCode: handoffDenial.denialCode,
          denialReason: handoffDenial.denialReason,
          status: handoffDenial.status,
          filedAt: handoffDenial.filedAt,
        };
        payload.appeal_id = String(handoffDenial.id ?? '');
        payload.appealId = String(handoffDenial.id ?? '');
      }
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

    if (
      variance.routedToAppeal &&
      variance.status === VarianceStatus.INVESTIGATING
    ) {
      throw new ReconInvalidStateTransitionError(
        'Variance is in the denials appeal workflow. Record Won/Lost on the Denials worklist (WP-93).',
      );
    }

    if (variance.status !== VarianceStatus.INVESTIGATING) {
      throw new ReconInvalidStateTransitionError(
        `Variance ${varianceId} is already resolved (${variance.status}).`,
      );
    }

    const action = String(dto.action ?? '').toUpperCase();
    let resolution = dto.resolution;
    if (!resolution && action === 'WRITE_OFF') {
      resolution = VarianceStatus.WRITTEN_OFF;
    } else if (!resolution && action === 'RECOVERED') {
      resolution = VarianceStatus.RECOVERED;
    }

    if (resolution === VarianceStatus.WRITTEN_OFF || action === 'WRITE_OFF') {
      const reason = dto.reason ?? dto.notes;
      if (!reason || !reason.trim()) {
        throw new ReconValidationFailedError('reason absent on a write-off');
      }
    }

    if (!resolution) {
      resolution = VarianceStatus.RECOVERED;
    }

    const result = this.varianceService.resolveVariance({
      variance,
      resolution,
      resolvedAed: dto.resolvedAed,
      notes: dto.notes ?? dto.reason,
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

    const eventName =
      result.resolvedVariance.status === VarianceStatus.WRITTEN_OFF
        ? 'variance.written_off'
        : 'reconciliation.variance.resolved';
    this.emitReconEvent(eventName, tenantId, {
      varianceId,
      reconciliationId: variance.reconciliationId,
      status: result.resolvedVariance.status,
      resolvedAed: result.resolvedVariance.resolvedAed,
    });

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
  async getExceptions(caseId: string, tenantId = 'tenant-default') {
    const recon = await this.loadRecon(caseId, tenantId);
    return this.formatExceptionsForCase(recon);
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
      coerceResolutionKind(dto.resolutionKind) ??
      coerceResolutionKind(dto.resolution_kind) ??
      ReconExceptionResolutionKind.CORRELATED;

    const correlatedActivityId = (
      dto.correlatedActivityId ?? dto.correlated_activity_id
    )?.trim();

    if (
      resolutionKind === ReconExceptionResolutionKind.CORRELATED &&
      exception.kind === ReconExceptionKind.MISSING_REMIT_LINE
    ) {
      if (!correlatedActivityId) {
        throw new BadRequestException(
          'correlatedActivityId is required when resolving MissingRemitLine as Correlated.',
        );
      }
      const remittance = recon.remittanceId ? this.remittances.get(recon.remittanceId) : null;
      const eraLine = (remittance?.lines ?? []).find(
        (l) => String(l.activityId).trim() === correlatedActivityId,
      );
      if (!eraLine) {
        throw new BadRequestException(
          `No ERA remit line with activityId "${correlatedActivityId}" on this remittance.`,
        );
      }
    }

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

    if (
      resolutionKind === ReconExceptionResolutionKind.CORRELATED &&
      exception.kind === ReconExceptionKind.MISSING_REMIT_LINE &&
      correlatedActivityId
    ) {
      this.applyCorrelatedMissingLineLink(recon, exception, correlatedActivityId);
      this.resolveCorrelatedExtraException(
        recon,
        correlatedActivityId,
        actorId,
        dto.notes,
      );
    }

    const gateClear = (() => {
      const openAfter = this.exceptionsForRecon(recon.id).filter(
        (e) => e.status === ReconExceptionStatus.OPEN,
      ).length;
      if (openAfter === 0) {
        recon.investigationStatus = InvestigationStatus.RESOLVED;
        this.reconciliations.set(recon.id, recon);
        return true;
      }
      return false;
    })();

    let handoffPayload: Partial<ResolveExceptionResponseDto> = {};
    if (gateClear) {
      handoffPayload = await this.recomputeAfterException(recon, tenantId, actorId);
    }

    const auditPayload = {
      tenantId,
      reconciliationId: recon.id,
      caseId: recon.caseId,
      claimId: recon.claimId,
      exceptionId,
      action: 'exception_resolved',
      resolutionKind: String(result.resolvedException.resolutionKind),
      notes: dto.notes ?? null,
      actorId,
      investigationStatus: result.updatedInvestigationStatus,
      timestamp: new Date().toISOString(),
    };
    this.audits.push(auditPayload);
    if (this.repo.canPersist(tenantId)) {
      await this.repo.appendReconAudit(tenantId, auditPayload);
    }
    this.emitReconEvent('reconciliation.exception.resolved', tenantId, auditPayload);

    return {
      exceptionId,
      status: result.resolvedException.status,
      resolutionKind: String(result.resolvedException.resolutionKind),
      resolvedAt: result.resolvedException.resolvedAt?.toISOString() ?? new Date().toISOString(),
      reconciliationInvestigationStatus: result.updatedInvestigationStatus,
      ...handoffPayload,
    };
  }

  /**
   * Human review of agent recommendation (HLD Assist / Group L).
   * Accept → apply stored actions + accuracy bump.
   * Reject/Override → no apply + divergence (eight categories required).
   * Escalate → status only; no money/denial mutation.
   */
  async reviewAgentDecision(
    caseId: string,
    dto: ReviewAgentDecisionDto,
    tenantId = 'tenant-default',
    reviewerId = 'user-reviewer',
  ) {
    const recon = await this.loadRecon(caseId, tenantId);
    const raw = String(dto.decision ?? '').toLowerCase().trim();
    const accepted =
      raw === 'accept' ||
      raw === 'accepted' ||
      raw === 'agree' ||
      raw === 'approve';
    const escalated = raw === 'escalate' || raw === 'escalated';
    const rejected =
      raw === 'reject' ||
      raw === 'rejected' ||
      raw === 'override' ||
      raw === 'disagree';
    if (!accepted && !rejected && !escalated) {
      throw new BadRequestException(
        `Invalid review decision "${dto.decision}". Use accept, reject, override, or escalate.`,
      );
    }

    const { isDivergenceCategory } = await import('./divergence-categories');
    if (rejected) {
      const cat = String(dto.reasonCategory ?? dto.reason_category ?? '').trim();
      if (!isDivergenceCategory(cat)) {
        throw new BadRequestException(
          'reject/override requires reasonCategory (one of eight WP-111 categories). Free-text alone is not enough.',
        );
      }
      if (!String(dto.overrideReason ?? dto.rejection_reason ?? '').trim()) {
        throw new BadRequestException(
          'reject/override requires overrideReason notes with the category.',
        );
      }
    }

    const decision = accepted ? 'accept' : escalated ? 'escalate' : 'reject';
    recon.humanDecision = decision;
    recon.overrideReason = dto.overrideReason ?? '';
    recon.humanReviewStatus = accepted
      ? 'accepted'
      : escalated
        ? 'escalated'
        : 'rejected';
    recon.reviewedById = reviewerId;
    recon.reviewedAt = new Date();
    recon.updatedAt = recon.reviewedAt;

    let denialRouted = false;
    if (accepted) {
      const mode = await this.resolveAgentMode(tenantId, recon.payerId);
      const confPct =
        (recon.confidence ?? 0) <= 1
          ? (recon.confidence ?? 0) * 100
          : (recon.confidence ?? 0);
      const lowConfidenceOverride =
        dto.reasonCategory != null &&
        String(dto.reasonCategory).trim() !== '' &&
        isDivergenceCategory(String(dto.reasonCategory).trim());
      if (
        mode === AgentMode.ASSIST &&
        confPct < ASSIST_CONFIDENCE_FLOOR &&
        !lowConfidenceOverride
      ) {
        throw new BadRequestException(
          `Assist Accept blocked: confidence ${Math.round(confPct * 100) / 100}% is below ${ASSIST_CONFIDENCE_FLOOR}%. Provide reasonCategory (one of eight WP-111 categories) to override.`,
        );
      }
      const actions = recon.pendingActions ?? {
        shouldPost: false,
        varianceCase: null,
        denialHandoff: null,
      };
      let caseRef = this.cases.get(recon.caseId);
      if (!caseRef && this.repo.canPersist(tenantId)) {
        const found = await this.repo.findReconciliation(tenantId, caseId);
        caseRef = found?.caseRef ?? undefined;
        if (caseRef) this.cases.set(caseRef.id, caseRef);
      }
      if (!caseRef) {
        throw new BadRequestException(
          'Cannot Accept: claim case spine missing for side-effect apply.',
        );
      }
      const existingVariance = this.findOpenVarianceForRecon(recon.id);
      const denialRecord = await this.applyAgentSideEffects({
        autonomous: false,
        forceApply: true,
        tenantId,
        agentOutput: { actions },
        variance: existingVariance,
        caseRef,
        reconciliation: recon,
      });
      denialRouted = Boolean(denialRecord);
      await this.graduation.recordReviewOutcome({
        tenantId,
        payerId: recon.payerId,
        agreed: true,
        caseId: recon.caseId,
        actualOutcome: 'accept',
      });
    } else if (rejected) {
      await this.recordDivergence(
        tenantId,
        recon,
        reviewerId,
        dto.overrideReason ?? '',
        dto.reasonCategory!,
      );
      await this.graduation.recordReviewOutcome({
        tenantId,
        payerId: recon.payerId,
        agreed: false,
        caseId: recon.caseId,
        actualOutcome: 'reject',
      });
    } else if (escalated) {
      await this.graduation.recordReviewOutcome({
        tenantId,
        payerId: recon.payerId,
        agreed: false,
        caseId: recon.caseId,
        actualOutcome: 'escalate',
      });
    }
    // escalate: status only — SLA clock continues; no apply / no divergence mint

    this.reconciliations.set(recon.id, recon);

    if (this.assertPersistAllowed(tenantId)) {
      await this.repo.updateReconciliation(tenantId, recon);
      await this.repo.saveAgentDecisionFeedback(tenantId, {
        caseId: isUuid(recon.caseId) ? recon.caseId : null,
        claimId: recon.claimId,
        payerId: recon.payerId,
        decision: recon.decision ?? 'OPEN_VARIANCE',
        explanation: recon.explanation ?? '',
        humanDecision: decision,
        overrideReason: dto.overrideReason ?? '',
        reasonCategory: dto.reasonCategory,
        humanReviewStatus: recon.humanReviewStatus ?? undefined,
        accepted,
        pendingActions: recon.pendingActions ?? undefined,
        agentDecisionId: recon.agentDecisionId,
      });
    }

    this.audits.push({
      tenantId,
      claimId: recon.claimId,
      actor: reviewerId,
      action: accepted
        ? 'agent_decision_accepted'
        : escalated
          ? 'agent_decision_escalated'
          : 'agent_decision_rejected',
      detail: [dto.reasonCategory, dto.overrideReason].filter(Boolean).join(': '),
      timestamp: recon.reviewedAt.toISOString(),
    });

    return {
      reconciliationId: recon.id,
      claimId: recon.claimId,
      humanDecision: decision,
      human_review_status: recon.humanReviewStatus,
      overrideReason: dto.overrideReason ?? '',
      reasonCategory: dto.reasonCategory ?? null,
      reviewedBy: reviewerId,
      reviewedAt: recon.reviewedAt.toISOString(),
      status: 'Reviewed',
      action: decision,
      denialRouted,
    };
  }

  /** Accept/Reject a pending cross-ERA match proposal (Assist/Shadow). */
  async reviewCrossEraSuggestion(
    caseId: string,
    dto: ReviewCrossEraSuggestionDto,
    tenantId = 'tenant-default',
    reviewerId = 'user-reviewer',
  ) {
    const recon = await this.loadRecon(caseId, tenantId);
    const suggestion = this.crossEraSuggestion.findById(dto.suggestionId);
    if (!suggestion || suggestion.reconciliationId !== recon.id) {
      throw new NotFoundException(
        `Cross-ERA suggestion ${dto.suggestionId} not found for this reconciliation.`,
      );
    }

    const raw = String(dto.decision ?? '').toLowerCase().trim();
    const accepted = raw === 'accept' || raw === 'accepted';
    const rejected = raw === 'reject' || raw === 'rejected';
    if (!accepted && !rejected) {
      throw new BadRequestException('decision must be accept or reject.');
    }

    if (rejected) {
      this.crossEraSuggestion.markRejected(dto.suggestionId);
      recon.pendingCrossEraMatches = this.crossEraSuggestion.listPendingForRecon(recon.id);
      this.reconciliations.set(recon.id, recon);
      return {
        suggestionId: dto.suggestionId,
        status: 'rejected',
        pendingCount: recon.pendingCrossEraMatches.length,
      };
    }

    const remittance = this.remittances.get(suggestion.remittanceId);
    if (!remittance) {
      throw new NotFoundException(`Remittance ${suggestion.remittanceId} not found.`);
    }

    const proposal = this.crossEraSuggestion.proposalFromSuggestion(suggestion);
    const applied = this.crossEraMatcher.applyProposals(
      recon.claimId,
      suggestion.remittanceId,
      remittance.lines ?? [],
      [proposal],
    );
    this.applyCrossEraApplications(tenantId, recon.claimId, applied.applications);

    const updatedRemittance = { ...remittance, lines: applied.lines };
    this.remittances.set(remittance.id, updatedRemittance);
    if (recon.remittanceId === remittance.id) {
      recon.remittance = updatedRemittance;
    }

    this.crossEraSuggestion.markAccepted(dto.suggestionId);
    recon.pendingCrossEraMatches = this.crossEraSuggestion.listPendingForRecon(recon.id);
    this.reconciliations.set(recon.id, recon);

    this.audits.push({
      tenantId,
      claimId: recon.claimId,
      actor: reviewerId,
      action: 'cross_era_match_accepted',
      suggestionId: dto.suggestionId,
      matchResult: suggestion.matchResult,
      paymentAed: suggestion.paymentAed,
      timestamp: new Date().toISOString(),
    });

    return {
      suggestionId: dto.suggestionId,
      status: 'accepted',
      matchResult: suggestion.matchResult,
      pendingCount: recon.pendingCrossEraMatches.length,
      varianceStatus: this.findVarianceForClaim(recon)?.status ?? null,
    };
  }

  private readonly divergences: Record<string, unknown>[] = [];

  listTrustCells(tenantId: string) {
    return this.graduation.listCells(tenantId);
  }

  listDivergences(tenantId: string, status?: string) {
    return this.graduation.listDivergences(tenantId, status);
  }

  getDivergence(tenantId: string, id: string) {
    return this.graduation.getDivergence(tenantId, id);
  }

  resolveDivergence(
    tenantId: string,
    id: string,
    body: { category: string; notes: string },
    resolvedBy: string,
  ) {
    return this.graduation.resolveDivergence(tenantId, id, {
      category: body.category,
      notes: body.notes,
      resolvedBy,
    });
  }

  listLearningEvents(tenantId: string, limit?: number) {
    return this.graduation.listLearningEvents(tenantId, limit);
  }

  async listVariances(tenantId: string) {
    if (this.repo.canPersist(tenantId)) {
      const ctx = await this.repo.loadWorklistContext(tenantId);
      for (const v of ctx.variances) this.variances.set(v.id, v);
    }
    const rows = Array.from(this.variances.values()).filter((v) => v.tenantId === tenantId);
    return rows.map((v) => ({
      id: v.id,
      reconciliation: v.reconciliationId,
      remit_line: v.remitLineId,
      amount_aed: v.amountAed,
      denial_code: v.denialCodeId,
      reason: v.reason,
      reason_code: v.reasonCode,
      status: v.status,
      owner: v.ownerDisplayName ?? v.ownerId,
      due_at: v.dueAt?.toISOString() ?? null,
      resolved_aed: v.resolvedAed,
      routed_to_appeal: v.routedToAppeal,
      appeal_id: v.appealId,
      created_at: v.createdAt?.toISOString() ?? new Date().toISOString(),
    }));
  }

  private async recordDivergence(
    tenantId: string,
    recon: ReconciliationEntity,
    reviewerId: string,
    notes: string,
    reasonCategory: string,
  ) {
    const row = {
      id: `div-${recon.id}-${Date.now()}`,
      tenantId,
      caseId: recon.caseId,
      claimId: recon.claimId,
      agent: 'reconciliation',
      payer: recon.payerId,
      agentDecision: recon.decision ?? '',
      humanDecision: 'reject',
      reasonCategory,
      notes,
      status: 'OPEN',
      detectedAt: new Date().toISOString(),
      createdBy: reviewerId,
    };
    this.divergences.push(row);
    this.assertPersistAllowed(tenantId);
    await this.repo.createDivergenceRecord(tenantId, {
        caseId: recon.caseId,
        payer: recon.payerId,
        agentDecision: String(recon.decision ?? ''),
        humanDecision: 'reject',
        notes: `[${reasonCategory}] ${notes}`,
        reasonCategory,
        createdBy: reviewerId,
      });
  }

  private hasUnpaidActivityResolution(reconciliationId: string): boolean {
    return this.exceptionsForRecon(reconciliationId).some(
      (e) =>
        e.status === ReconExceptionStatus.RESOLVED &&
        coerceResolutionKind(String(e.resolutionKind ?? '')) ===
          ReconExceptionResolutionKind.UNPAID_ACTIVITY,
    );
  }

  private hasDataDiscrepancyResolution(reconciliationId: string): boolean {
    return this.exceptionsForRecon(reconciliationId).some(
      (e) =>
        e.status === ReconExceptionStatus.RESOLVED &&
        coerceResolutionKind(String(e.resolutionKind ?? '')) ===
          ReconExceptionResolutionKind.DATA_DISCREPANCY,
    );
  }

  private createUnpaidLedgerEntries(
    tenantId: string,
    recon: ReconciliationEntity,
    remittance: RemittanceEntity | null,
    varianceId: string,
    missingLines: Array<{ serviceLineId: string; activityId: string; netAed: number }>,
  ): void {
    for (const line of missingLines) {
      this.adjustmentLedger.createExpectation({
        tenantId,
        claimId: recon.claimId,
        activityId: line.activityId,
        serviceLineId: line.serviceLineId,
        expectedAed: line.netAed,
        originRemittanceId: remittance?.id ?? recon.remittanceId ?? '',
        reconciliationId: recon.id,
        varianceId,
      });
    }
  }

  private collectUnpaidMissingLinesFromExceptions(
    caseRef: CaseReference,
    reconciliationId: string,
  ): Array<{ serviceLineId: string; activityId: string; netAed: number }> {
    const resolvedUnpaidMissing = this.exceptionsForRecon(reconciliationId).filter(
      (e) =>
        e.status === ReconExceptionStatus.RESOLVED &&
        coerceResolutionKind(String(e.resolutionKind ?? '')) ===
          ReconExceptionResolutionKind.UNPAID_ACTIVITY &&
        e.kind === ReconExceptionKind.MISSING_REMIT_LINE,
    );
    const seen = new Set<string>();
    const lines: Array<{ serviceLineId: string; activityId: string; netAed: number }> = [];
    for (const exc of resolvedUnpaidMissing) {
      const sLine =
        (exc.serviceLineId
          ? (caseRef.serviceLines ?? []).find((s) => s.id === exc.serviceLineId)
          : undefined) ??
        (caseRef.serviceLines ?? []).find(
          (s) => String(s.activityId).trim() === String(exc.activityId).trim(),
        );
      if (!sLine || seen.has(sLine.id)) continue;
      seen.add(sLine.id);
      lines.push({
        serviceLineId: sLine.id,
        activityId: sLine.activityId,
        netAed: sLine.netAed,
      });
    }
    return lines;
  }

  /**
   * WP-86: link an ERA remit line to a billed service line when IDs differ but same service.
   */
  private applyCorrelatedMissingLineLink(
    recon: ReconciliationEntity,
    exception: ReconExceptionEntity,
    eraActivityId: string,
  ) {
    const remittance = recon.remittanceId ? this.remittances.get(recon.remittanceId) : null;
    const caseRef = this.cases.get(recon.caseId);
    if (!remittance || !caseRef) return;

    const billedActivityId = String(exception.activityId).trim();
    const serviceLine =
      (caseRef.serviceLines ?? []).find((s) => String(s.activityId).trim() === billedActivityId) ??
      (exception.serviceLineId
        ? (caseRef.serviceLines ?? []).find((s) => s.id === exception.serviceLineId)
        : undefined);
    if (!serviceLine) return;

    const lines = (remittance.lines ?? []).map((l) =>
      String(l.activityId).trim() === eraActivityId
        ? { ...l, serviceLineId: serviceLine.id }
        : l,
    );
    this.remittances.set(remittance.id, { ...remittance, lines });
  }

  /** When a missing billed line is linked to an ERA line, clear the sibling ExtraRemitLine exception. */
  private resolveCorrelatedExtraException(
    recon: ReconciliationEntity,
    eraActivityId: string,
    actorId: string,
    notes?: string,
  ) {
    const allExceptions = this.exceptionsForRecon(recon.id);
    const extra = allExceptions.find(
      (e) =>
        e.status === ReconExceptionStatus.OPEN &&
        e.kind === ReconExceptionKind.EXTRA_REMIT_LINE &&
        String(e.activityId).trim() === eraActivityId,
    );
    if (!extra) return;

    const result = this.exceptionGate.resolveException({
      exception: extra,
      resolutionKind: ReconExceptionResolutionKind.CORRELATED,
      notes: notes ?? extra.resolutionNotes ?? undefined,
      resolvedById: actorId,
      allExceptionsForRecon: allExceptions,
    });
    this.exceptions.set(extra.id, result.resolvedException);
    recon.investigationStatus = result.updatedInvestigationStatus;
    this.reconciliations.set(recon.id, recon);
  }

  /**
   * WP-86: after investigation gate clears, re-match/classify/rollup; UnpaidActivity → variance + Denials.
   */
  private async recomputeAfterException(
    recon: ReconciliationEntity,
    tenantId: string,
    actorId: string,
  ): Promise<Partial<ResolveExceptionResponseDto>> {
    const remittance = recon.remittanceId ? this.remittances.get(recon.remittanceId) : null;
    let caseRef = this.cases.get(recon.caseId);
    if (!remittance || !caseRef) return {};

    if (!(caseRef.serviceLines ?? []).length && this.repo.canPersist(tenantId)) {
      const loaded = await this.repo.findReconciliation(tenantId, recon.caseId);
      if (loaded?.caseRef) {
        caseRef = loaded.caseRef;
        this.cases.set(caseRef.id, caseRef);
      }
    }

    const unpaidActivityResolved = this.hasUnpaidActivityResolution(recon.id);
    const dataDiscrepancyResolved = this.hasDataDiscrepancyResolution(recon.id);
    const resolvedCorrelated = this.exceptionsForRecon(recon.id).filter(
      (e) =>
        e.status === ReconExceptionStatus.RESOLVED &&
        e.resolutionKind === ReconExceptionResolutionKind.CORRELATED,
    );
    for (const exc of resolvedCorrelated) {
      if (exc.kind !== ReconExceptionKind.EXTRA_REMIT_LINE) continue;
      const extraLine = (remittance.lines ?? []).find(
        (l) => String(l.activityId).trim() === String(exc.activityId).trim(),
      );
      if (
        extraLine &&
        !(caseRef.serviceLines ?? []).some(
          (s) => String(s.activityId).trim() === String(extraLine.activityId).trim(),
        )
      ) {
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
    }

    const submission = this.submissions.get(recon.claimId) ?? {
      id: `sub-${recon.claimId}`,
      tenantId,
      caseId: recon.caseId,
      claimId: recon.claimId,
      payerId: recon.payerId,
      submissionStatus: SubmissionStatus.ACKNOWLEDGED,
    };

    const mode = await this.resolveAgentMode(tenantId, recon.payerId);
    const autonomous = mode === AgentMode.AUTONOMOUS;
    const existingOpenVariance = this.findOpenVarianceForRecon(recon.id);
    const materialityToleranceAed = await this.resolveMaterialityTolerance(tenantId);

    const agentResult = this.agent.executeReconciliation({
      tenantId,
      remittance,
      remitLines: remittance.lines ?? [],
      claimSubmission: submission,
      caseRef,
      mode,
      materialityToleranceAed,
      reconciliation: recon,
      existingExceptions: Array.from(this.exceptions.values()).filter(
        (e) => e.reconciliationId === recon.id,
      ),
      hasOpenVariance: Boolean(existingOpenVariance),
      existingOpenVariance,
    });

    this.remittances.set(agentResult.remittance.id, agentResult.remittance);
    this.reconciliations.set(recon.id, {
      ...agentResult.reconciliation,
      id: recon.id,
      dataIssueFlag: dataDiscrepancyResolved ? true : recon.dataIssueFlag,
      dataIssueNotes: dataDiscrepancyResolved
        ? this.exceptionsForRecon(recon.id)
            .filter(
              (e) =>
                e.status === ReconExceptionStatus.RESOLVED &&
                coerceResolutionKind(String(e.resolutionKind ?? '')) ===
                  ReconExceptionResolutionKind.DATA_DISCREPANCY,
            )
            .map((e) => e.resolutionNotes)
            .filter(Boolean)
            .join('; ') || 'ERA / remittance issue documented'
        : recon.dataIssueNotes,
    });

    if (dataDiscrepancyResolved) {
      if (this.repo.canPersist(tenantId)) {
        await this.repo.saveIngestGraph({
          tenantId,
          remittance: agentResult.remittance,
          reconciliation: {
            ...this.reconciliations.get(recon.id)!,
            id: recon.id,
          },
          exceptions: agentResult.exceptions,
          variance: null,
          caseRef,
          agentOutput: agentResult.agentOutput,
        });
      }
      const flaggedRecon = this.reconciliations.get(recon.id)!;
      this.emitReconEvent('reconciliation.data_issue.flagged', tenantId, {
        reconciliationId: recon.id,
        claimId: recon.claimId,
        notes: flaggedRecon.dataIssueNotes,
      });
      return { data_issue_flag: true };
    }

    let variance: VarianceEntity | null = null;
    if (autonomous && agentResult.variance) {
      variance = agentResult.variance;
      this.variances.set(variance.id, variance);
    }

    if (this.repo.canPersist(tenantId)) {
      await this.repo.saveIngestGraph({
        tenantId,
        remittance: agentResult.remittance,
        reconciliation: { ...agentResult.reconciliation, id: recon.id },
        exceptions: agentResult.exceptions,
        variance: autonomous ? variance : null,
        caseRef,
        agentOutput: agentResult.agentOutput,
      });
    }

    for (const ex of agentResult.exceptions) {
      const key = `${ex.kind}:${ex.activityId ?? ''}`;
      const duplicate = this.exceptionsForRecon(recon.id).some(
        (prior) => `${prior.kind}:${prior.activityId ?? ''}` === key,
      );
      if (!duplicate) {
        this.exceptions.set(ex.id, ex);
      }
    }

    const openExceptionCount = this.countOpenExceptions(recon.id);
    if (openExceptionCount === 0) {
      this.reconciliations.set(recon.id, {
        ...this.reconciliations.get(recon.id)!,
        investigationStatus: InvestigationStatus.RESOLVED,
      });
    }

    const missingLines = this.collectUnpaidMissingLinesFromExceptions(caseRef, recon.id);

    if (missingLines.length > 0) {
      const resolvedUnpaidMissing = this.exceptionsForRecon(recon.id).filter(
        (e) =>
          e.status === ReconExceptionStatus.RESOLVED &&
          coerceResolutionKind(String(e.resolutionKind ?? '')) ===
            ReconExceptionResolutionKind.UNPAID_ACTIVITY &&
          e.kind === ReconExceptionKind.MISSING_REMIT_LINE,
      );
      const flagResult = this.varianceService.flagUnpaidMissingLines({
        reconciliation: { ...agentResult.reconciliation, id: recon.id },
        caseRef,
        missingLines,
        reviewerId: actorId,
        reasoning: resolvedUnpaidMissing
          .map((e) => e.resolutionNotes)
          .filter(Boolean)
          .join('; ') || undefined,
        existingOpenVariance: this.findOpenVarianceForRecon(recon.id),
        openExceptionCount: 0,
      });
      return this.commitFlagVarianceResult(
        tenantId,
        { ...agentResult.reconciliation, id: recon.id },
        caseRef,
        remittance,
        flagResult,
        missingLines,
      );
    }

    if (unpaidActivityResolved) {
      this.logger.warn(
        `UnpaidActivity resolved for ${recon.claimId} but no billed lines to flag — skipping auto-post.`,
      );
      return {};
    }

    await this.applyAgentSideEffects({
      autonomous,
      tenantId,
      agentOutput: agentResult.agentOutput,
      variance,
      caseRef,
      reconciliation: {
        ...agentResult.reconciliation,
        id: recon.id,
        dataIssueFlag: this.reconciliations.get(recon.id)?.dataIssueFlag,
      },
    });

    return {};
  }

  private async commitFlagVarianceResult(
    tenantId: string,
    recon: ReconciliationEntity,
    caseRef: CaseReference,
    remittance: RemittanceEntity | null,
    result: FlagVarianceResult,
    unpaidMissingLines: Array<{ serviceLineId: string; activityId: string; netAed: number }> = [],
  ): Promise<Partial<ResolveExceptionResponseDto>> {
    this.variances.set(result.variance.id, result.variance);
    this.cases.set(caseRef.id, result.updatedCase);
    this.audits.push(result.auditPayload);

    this.emitReconEvent('reconciliation.variance.flagged', tenantId, {
      varianceId: result.variance.id,
      reconciliationId: recon.id,
      claimId: recon.claimId,
      amountAed: result.variance.amountAed,
      routedToAppeal: result.variance.routedToAppeal,
    });
    if (result.variance.routedToAppeal) {
      this.emitReconEvent('variance.routed_to_appeal', tenantId, {
        varianceId: result.variance.id,
        claimId: recon.claimId,
      });
    }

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

    const variancePayload = {
      id: result.variance.id,
      reconciliation: result.variance.reconciliationId,
      remit_line: result.variance.remitLineId,
      amount_aed: result.variance.amountAed,
      denial_code: result.variance.denialCodeId,
      reason: result.variance.reason,
      reason_code: result.variance.reasonCode,
      status: result.variance.status,
      routed_to_appeal: result.variance.routedToAppeal,
      appeal_id: result.variance.appealId,
      created_at: result.variance.createdAt.toISOString(),
    };

    const response: Partial<ResolveExceptionResponseDto> = {
      denial_routed: result.variance.routedToAppeal,
      variance: variancePayload,
      denial: null,
    };

    if (result.variance.routedToAppeal) {
      const denialCaseId = await this.ensureDenialForVariance(tenantId, result.variance);
      if (denialCaseId) {
        const serialized = this.denialsService.serializeDenial(
          await this.denialsService.getById(denialCaseId),
        );
        response.denial = serialized.fe_case;
        response.denial_routed = true;
      } else {
        const handoffDenial = (await this.denialsService.ingestReconHandoff({
          claimId: recon.claimId,
          caseId: recon.caseId,
          payerId: recon.payerId,
          amountAed: result.variance.amountAed,
          denialCode: result.variance.denialCodeId ?? 'PRCE-002',
          denialReason: result.variance.reason ?? 'Disputed shortfall',
          reasonCode: String(result.variance.reasonCode),
          remittanceId: remittance?.id ?? '',
          tenantId,
          varianceId: result.variance.id,
          patientName: caseRef.patientName ?? '—',
          payerName: caseRef.payerName ?? recon.payerId,
        })) as unknown as Record<string, unknown>;
        response.denial = {
          id: handoffDenial.denial_number ?? handoffDenial.id,
          denial_id: handoffDenial.denial_id ?? handoffDenial.id,
          denial_number: handoffDenial.denial_number,
          claimId: handoffDenial.claimId,
          patientName: handoffDenial.patientName,
          payer: handoffDenial.payer,
          amountAed: handoffDenial.amountAed,
          denialCode: handoffDenial.denialCode,
          denialReason: handoffDenial.denialReason,
          status: handoffDenial.status,
          filedAt: handoffDenial.filedAt,
        };
        response.denial_routed = true;
      }
    }

    if (unpaidMissingLines.length > 0) {
      this.createUnpaidLedgerEntries(
        tenantId,
        recon,
        remittance,
        result.variance.id,
        unpaidMissingLines,
      );
    }

    return response;
  }

  /**
   * Attaches worklist aggregation context
   */
  private async materializeRoutedDenials(
    tenantId: string,
    variances: VarianceEntity[],
  ): Promise<void> {
    this.denialCaseByVarianceId.clear();
    this.denialMetaByVarianceId.clear();
    this.denialMaterializationFailed.clear();
    for (const v of variances) {
      if (!v.routedToAppeal) continue;
      const denialCaseId = await this.ensureDenialForVariance(tenantId, v);
      if (!denialCaseId) {
        if (this.repo.canPersist(tenantId)) {
          this.denialMaterializationFailed.set(
            v.id,
            'Denial case could not be created — retry from Denials or contact support',
          );
        }
        continue;
      }
      this.denialCaseByVarianceId.set(v.id, denialCaseId);
      try {
        const denial = await this.denialsService.getById(denialCaseId);
        const appealStatus = denial.appeals?.[0]?.status ?? null;
        const denialStatus = mapAppealStatusToWorklist(denial.status, appealStatus);
        this.denialMetaByVarianceId.set(v.id, {
          denialStatus,
          appealStatus: appealStatus ? String(appealStatus) : null,
        });
      } catch (err) {
        this.logger.warn(
          `denialMeta ${denialCaseId}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
  }

  /** Idempotent DenialCase + Appeal for routed variances (recon → denials handoff). */
  private async ensureDenialForVariance(
    tenantId: string,
    variance: VarianceEntity,
  ): Promise<string | null> {
    if (!variance.routedToAppeal || !this.repo.canPersist(tenantId) || !isUuid(variance.id)) {
      return null;
    }
    try {
      const denial = await this.repo.withTenantDb(tenantId, async (db) => {
        await this.repo.upsertVarianceOnDb(db, tenantId, variance);
        return this.denialsService.createDenialFromVariance(variance.id, tenantId, db);
      });
      const appealId = (denial as { appeals?: { id: string }[] }).appeals?.[0]?.id;
      if (appealId) {
        variance.appealId = appealId;
        variance.routedToAppeal = true;
        this.variances.set(variance.id, variance);
        await this.repo.upsertVariance(tenantId, variance);
      }
      return String((denial as { id: string }).id);
    } catch (err) {
      this.logger.warn(
        `ensureDenialForVariance ${variance.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }

  private async attachWorklistContext(
    tenantId: string,
    remittances: RemittanceEntity[],
    query?: RemittanceWorklistQueryDto,
  ): Promise<any[]> {
    const results: any[] = [];
    const modeCache = new Map<string, AgentMode>();

    for (const rem of remittances) {
      const recon = Array.from(this.reconciliations.values()).find((r) => r.remittanceId === rem.id);
      const status = recon?.status ?? ReconStatus.UNMATCHED;
      const investigationStatus = recon?.investigationStatus ?? InvestigationStatus.NONE;
      const caseRef = recon ? this.cases.get(recon.caseId) : null;
      const varianceCase = recon ? this.findVarianceForClaim(recon) : null;
      const exceptionsForRecon = recon
        ? Array.from(this.exceptions.values()).filter(
            (e) =>
              e.reconciliationId === recon.id &&
              e.status === ReconExceptionStatus.OPEN,
          )
        : [];

      const hasShortfallLines = (rem.lines ?? []).some(
        (l) =>
          l.status === RemitLineStatus.UNDERPAID ||
          l.status === RemitLineStatus.SHORT_PAID,
      );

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

      const denialCaseId = varianceCase
        ? this.denialCaseByVarianceId.get(varianceCase.id) ?? null
        : null;

      const denialMeta = varianceCase
        ? this.denialMetaByVarianceId.get(varianceCase.id)
        : null;

      const denialStatus =
        denialMeta?.denialStatus ??
        (varianceCase?.status === VarianceStatus.WRITTEN_OFF
          ? 'written_off'
          : varianceCase?.status === VarianceStatus.RECOVERED
            ? 'won'
            : null);

      const appealStatus =
        denialMeta?.appealStatus ??
        (denialCaseId && varianceCase?.routedToAppeal ? 'PENDING' : null);

      const nextAction = deriveReconNextAction({
        postedAt: recon?.postedAt,
        openExceptionCount: exceptionsForRecon.length,
        investigationStatus,
        rollupStatus: status,
        varianceStatus: varianceCase?.status ?? null,
        denialStatus,
        denialCaseId,
        routedToAppeal: varianceCase?.routedToAppeal,
        hasShortfallLines,
        dataIssueFlag: Boolean(recon?.dataIssueFlag),
      });

      const canPost =
        !recon?.postedAt &&
        !recon?.dataIssueFlag &&
        exceptionsForRecon.length === 0 &&
        (nextAction === 'POST_PAYMENT' ||
          (Boolean(recon?.paidAed && recon.paidAed > 0) &&
            varianceCase?.status === VarianceStatus.INVESTIGATING));

      const formattedInvestigationStatus =
        investigationStatus === InvestigationStatus.OPEN ||
        String(investigationStatus).toUpperCase() === 'OPEN' ||
        exceptionsForRecon.length > 0
          ? 'Open'
          : investigationStatus === InvestigationStatus.RESOLVED ||
            String(investigationStatus).toUpperCase() === 'RESOLVED'
          ? 'Resolved'
          : 'None';

      const denialNumber = denialCaseId
        ? recon?.claimId?.startsWith('APL-')
          ? recon.claimId
          : `APL-${recon?.claimId?.replace(/^(CLM|clm)[-_]?/, '') ?? '—'}`
        : null;

      let agentMode = AgentMode.SHADOW;
      if (recon) {
        const cached = modeCache.get(recon.payerId);
        if (cached) {
          agentMode = cached;
        } else {
          agentMode = await this.resolveAgentMode(tenantId, recon.payerId);
          modeCache.set(recon.payerId, agentMode);
        }
      }
      const agentRecommendation = recon
        ? this.buildAgentRecommendationForRecon(recon, rem.lines, agentMode)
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
        agentRecommendation,
        agent_recommendation: agentRecommendation,
        human_review_status:
          recon?.humanReviewStatus ??
          (recon?.humanDecision === 'accept' || recon?.humanDecision === 'accepted'
            ? 'accepted'
            : recon?.humanDecision === 'reject' || recon?.humanDecision === 'rejected'
              ? 'rejected'
              : null),
        denial_id: denialCaseId,
        denial_number: denialNumber,
        denial_status: denialStatus,
        appeal_status: appealStatus,
        denial_materialization_pending: Boolean(
          varianceCase?.routedToAppeal && !denialCaseId,
        ),
        denialMaterializationPending: Boolean(
          varianceCase?.routedToAppeal && !denialCaseId,
        ),
        denial_materialization_error: varianceCase
          ? this.denialMaterializationFailed.get(varianceCase.id) ?? null
          : null,
        denialMaterializationError: varianceCase
          ? this.denialMaterializationFailed.get(varianceCase.id) ?? null
          : null,
        next_action: nextAction,
        has_shortfall_lines: hasShortfallLines,
        hasShortfallLines,
        can_post: canPost,
        canPost,
        data_issue_flag: Boolean(recon?.dataIssueFlag),
        dataIssueFlag: Boolean(recon?.dataIssueFlag),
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
              owner: varianceCase.ownerDisplayName ?? varianceCase.ownerId,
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
