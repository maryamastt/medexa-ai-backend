import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  RemittanceIngestDto,
  RemittanceIngestResponseDto,
} from '../dto/ingest-remittance.dto';
import {
  PostPaymentDto,
  PostPaymentResponseDto,
} from '../dto/post-payment.dto';
import {
  CaseReference,
  ReconciliationEntity,
  RemittanceEntity,
  VarianceEntity,
} from '../entities/reconciliation.types';
import {
  AdjustmentMatchResult,
  AgentMode,
  PaymentStatus,
  SubmissionStatus,
  VarianceReasonCode,
  VarianceStatus,
} from '../enums';
import { DenialsService } from '../../denials/denials.service';
import { PaymentPostingService } from './payment-posting.service';
import { ReconciliationAgent } from './reconciliation-agent';
import { RemittanceIngestService } from './remittance-ingest.service';
import { GraduationService } from './graduation.service';
import { ReversalNettingService } from './reversal-netting.service';
import {
  CrossEraMatcherService,
  CrossEraMatchApplication,
} from './cross-era-matcher.service';
import { RemittanceAdjustmentLedgerService } from './remittance-adjustment-ledger.service';
import { OverpaymentCaseService } from './overpayment-case.service';
import { PlbAllocationService } from './plb-allocation.service';
import { CrossEraSuggestionService } from './cross-era-suggestion.service';
import { maybeBedrockExplain } from './recon-bedrock-explain';
import { publishPaymentReconciliationFhir } from './recon-fhir-payment-publish';
import { ReconciliationRepository } from '../reconciliation.repository';
import { isUuid } from '../../../common/tenancy/tenant-context';
import {
  agentOutputToApiFields,
  eraMetaFromRemittance,
} from './recon-agent-payload';
import {
  isDemoReconciliationExecutionContext,
  ReconciliationExecutionContext,
} from '../reconciliation-execution-context';
import { isDemoRunEnabled } from '../../demo_run/demo-run.constants';
import { ReconStateService } from './recon-state.service';
import { ReconVarianceManagerService } from './recon-variance-manager.service';

@Injectable()
export class ReconExecutionService {
  private readonly logger = new Logger(ReconExecutionService.name);

  constructor(
    private readonly state: ReconStateService,
    private readonly agent: ReconciliationAgent,
    private readonly ingestService: RemittanceIngestService,
    private readonly paymentPosting: PaymentPostingService,
    private readonly denialsService: DenialsService,
    private readonly repo: ReconciliationRepository,
    private readonly graduation: GraduationService,
    private readonly reversalNetting: ReversalNettingService,
    private readonly crossEraMatcher: CrossEraMatcherService,
    private readonly adjustmentLedger: RemittanceAdjustmentLedgerService,
    private readonly overpaymentCase: OverpaymentCaseService,
    private readonly plbAllocation: PlbAllocationService,
    private readonly crossEraSuggestion: CrossEraSuggestionService,
    private readonly varianceManager: ReconVarianceManagerService,
  ) {}

  async resolveAgentMode(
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

  prepareRemittanceLinesForAgent(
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
      this.state.reconciliations.set(options.reconciliation.id, options.reconciliation);
    }
    return { ...remittance, lines: proposed.lines };
  }

  applyCrossEraApplications(
    tenantId: string,
    claimId: string,
    applications: CrossEraMatchApplication[],
  ): void {
    for (const app of applications) {
      const expectation = this.adjustmentLedger.findById(app.expectationId);
      if (!expectation) continue;

      if (app.matchResult === AdjustmentMatchResult.DEDUCTION) {
        this.overpaymentCase.closeOnRecoupment(expectation.id, app.paymentAed, 'offset');
        this.state.emitReconEvent('reconciliation.adjustment.matched', tenantId, {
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
      const variance = this.state.variances.get(expectation.varianceId);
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

      this.state.variances.set(variance.id, variance);
      if (this.repo.canPersist(tenantId) && isUuid(variance.id)) {
        void this.repo.upsertVariance(tenantId, variance);
      }

      this.state.emitReconEvent('reconciliation.adjustment.matched', tenantId, {
        claimId,
        expectationId: app.expectationId,
        varianceId: variance.id,
        matchResult: app.matchResult,
        paymentAed: app.paymentAed,
        remitLineId: app.remitLineId,
      });
    }
  }

  detectOverpaymentAfterAgent(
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

  async applyDenialHandoff(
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
        this.state.variances.set(variance.id, variance);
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
    this.state.variances.set(variance.id, variance);
    return d as unknown as Record<string, unknown>;
  }

  async applyAgentSideEffects(params: {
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
      this.state.variances.set(variance.id, variance);
      params.caseRef.paymentStatus =
        params.reconciliation.paidAed > 0
          ? PaymentStatus.PARTIALLY_PAID
          : PaymentStatus.DENIED;
      this.state.cases.set(params.caseRef.id, params.caseRef);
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
    const persist = this.state.assertPersistAllowed(tenantId);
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

    let submission = this.state.submissions.get(claimRef);
    if (spine) {
      submission = this.repo.toSubmission(spine, claimRef);
      this.state.submissions.set(claimRef, submission);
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
      this.state.submissions.set(claimRef, submission);
    }

    let caseRef = this.state.cases.get(submission.caseId);
    const billedLines =
      spine?.serviceLines ??
      (submittedActivities.length > 0
        ? mapActivities(submittedActivities, submission.caseId)
        : mapActivities(lines, submission.caseId));
    if (spine) {
      caseRef = this.repo.toCaseRef(spine, claimRef);
      this.state.cases.set(caseRef.id, caseRef);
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
      this.state.cases.set(caseRef.id, caseRef);
    } else if (submittedActivities.length > 0) {
      caseRef.serviceLines = billedLines;
      this.state.cases.set(caseRef.id, caseRef);
    }

    const existingTxRefs = new Set(this.state.txRefs);
    if (persist && transactionReference) {
      if (await this.repo.hasTransactionReference(tenantId, transactionReference)) {
        existingTxRefs.add(transactionReference);
      }
    }

    const ingestResult = this.ingestService.ingest(dto, {
      tenantId,
      claimSubmission: submission,
      allowReplay: dto.allowReplay ?? dto.allow_replay,
      existingTransactionReferences: existingTxRefs,
    });

    if (transactionReference) {
      this.state.txRefs.add(transactionReference);
    }

    ingestResult.remittance.claimSubmissionId = submission.id;
    if (!isUuid(ingestResult.remittance.claimSubmissionId) && spine) {
      ingestResult.remittance.claimSubmissionId = spine.claimSubmissionId;
    }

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
    this.state.remittances.set(remittanceForAgent.id, remittanceForAgent);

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
    this.state.remittances.set(remittanceForAgent.id, remittanceForAgent);

    const autonomous = mode === AgentMode.AUTONOMOUS;
    const mutateSideEffects = autonomous || forceApply;
    const existingOpenVariance = this.varianceManager.findOpenVarianceForClaim(claimRef);
    const existingOpenVarianceFlag = Boolean(existingOpenVariance);
    const materialityToleranceAed = await this.state.resolveMaterialityTolerance(tenantId);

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

    this.state.remittances.set(agentResult.remittance.id, agentResult.remittance);
    this.state.reconciliations.set(agentResult.reconciliation.id, agentResult.reconciliation);
    for (const ex of agentResult.exceptions) {
      this.state.exceptions.set(ex.id, ex);
    }

    this.detectOverpaymentAfterAgent(
      tenantId,
      agentResult.reconciliation,
      agentResult.remittance,
    );

    let variance: VarianceEntity | null = null;
    if (mutateSideEffects && agentResult.variance) {
      variance = agentResult.variance;
      this.state.variances.set(variance.id, variance);
      caseRef!.paymentStatus = PaymentStatus.PARTIALLY_PAID;
      this.state.cases.set(caseRef!.id, caseRef!);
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
        this.state.reconciliations.set(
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

    this.state.emitReconEvent('reconciliation.remittance.ingested', tenantId, {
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

  async rerunReconciliation(
    caseId: string,
    remittanceId?: string,
    tenantId = 'tenant-default',
    loadReconFn?: (id: string, tenantId?: string) => Promise<ReconciliationEntity>,
  ) {
    const recon = loadReconFn
      ? await loadReconFn(caseId, tenantId)
      : await this.state.loadRecon(caseId, tenantId);

    const resolvedRemitId = remittanceId ?? recon.remittanceId;
    const remittance = resolvedRemitId ? this.state.remittances.get(resolvedRemitId) : null;
    if (!remittance) {
      throw new NotFoundException(`Remittance ${resolvedRemitId} not found.`);
    }

    const submission = this.state.submissions.get(recon.claimId) ?? {
      id: `sub-${recon.claimId}`,
      tenantId,
      caseId: recon.caseId,
      claimId: recon.claimId,
      payerId: recon.payerId,
      submissionStatus: SubmissionStatus.ACKNOWLEDGED,
    };

    const caseRef = this.state.cases.get(recon.caseId) ?? {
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
    const existingOpenVariance = this.varianceManager.findOpenVarianceForRecon(recon.id);
    const existingExceptions = this.state.exceptionsForRecon(recon.id);
    const materialityToleranceAed = await this.state.resolveMaterialityTolerance(tenantId);

    if (this.repo.canPersist(tenantId)) {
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

      this.state.remittances.set(agentResult.remittance.id, agentResult.remittance);
      this.state.reconciliations.set(agentResult.reconciliation.id, agentResult.reconciliation);
      for (const ex of agentResult.exceptions) {
        this.state.exceptions.set(ex.id, ex);
      }

      let variance: VarianceEntity | null = null;
      if (autonomous && agentResult.variance) {
        variance = agentResult.variance;
        this.state.variances.set(variance.id, variance);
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

    this.state.remittances.set(agentResult.remittance.id, agentResult.remittance);
    this.state.reconciliations.set(agentResult.reconciliation.id, agentResult.reconciliation);
    for (const ex of agentResult.exceptions) {
      this.state.exceptions.set(ex.id, ex);
    }

    let variance: VarianceEntity | null = null;
    if (autonomous && agentResult.variance) {
      variance = agentResult.variance;
      this.state.variances.set(variance.id, variance);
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

  async postPayment(
    caseId: string,
    dto: PostPaymentDto,
    tenantId = 'tenant-default',
    reviewerId = 'user-reviewer',
    loadReconFn?: (id: string, tenantId?: string) => Promise<ReconciliationEntity>,
  ): Promise<PostPaymentResponseDto> {
    const recon = loadReconFn
      ? await loadReconFn(caseId, tenantId)
      : await this.state.loadRecon(caseId, tenantId);

    const caseRef = this.state.cases.get(recon.caseId) ?? {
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
      openExceptionCount: this.state.countOpenExceptions(recon.id),
    });

    this.state.reconciliations.set(recon.id, result.updatedReconciliation);
    this.state.cases.set(caseRef.id, result.updatedCase);
    this.state.audits.push(result.auditPayload);

    this.state.emitReconEvent('reconciliation.payment.posted', tenantId, {
      reconciliationId: recon.id,
      claimId: recon.claimId,
      caseId: recon.caseId,
      postedAt: result.postedAt.toISOString(),
      paidAed: result.updatedReconciliation.paidAed,
    });

    if (this.state.assertPersistAllowed(tenantId)) {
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
}
