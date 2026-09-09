import { Injectable, NotFoundException } from '@nestjs/common';
import { RemittanceWorklistQueryDto } from '../dto/remittance-worklist.dto';
import {
  ReconciliationEntity,
  RemitLineEntity,
  RemittanceEntity,
  toCodeableValue,
  toMoney,
} from '../entities/reconciliation.types';
import {
  AgentMode,
  InvestigationStatus,
  PaymentStatus,
  ReconciliationPaymentStatus,
  ReconExceptionStatus,
  ReconStatus,
  RemitLineStatus,
  VarianceStatus,
} from '../enums';
import { toAgentRecommendation, ASSIST_CONFIDENCE_FLOOR } from './agent-recommendation.serializer';
import { formatExceptionForApi } from './exception-api.serializer';
import { deriveReconNextAction } from './derive-recon-next-action';
import { ReconciliationRepository } from '../reconciliation.repository';
import { GraduationService } from './graduation.service';
import { RemittanceAdjustmentLedgerService } from './remittance-adjustment-ledger.service';
import { CrossEraSuggestionService } from './cross-era-suggestion.service';
import { OverpaymentCaseService } from './overpayment-case.service';
import { ReconStateService } from './recon-state.service';
import { ReconVarianceManagerService } from './recon-variance-manager.service';

@Injectable()
export class ReconWorklistService {
  constructor(
    private readonly state: ReconStateService,
    private readonly varianceManager: ReconVarianceManagerService,
    private readonly repo: ReconciliationRepository,
    private readonly graduation: GraduationService,
    private readonly adjustmentLedger: RemittanceAdjustmentLedgerService,
    private readonly crossEraSuggestion: CrossEraSuggestionService,
    private readonly overpaymentCase: OverpaymentCaseService,
  ) {}

  status() {
    return {
      status: 'ready',
      module: 'reconciliation',
      remittancesCount: this.state.remittances.size,
      reconciliationsCount: this.state.reconciliations.size,
      variancesCount: this.state.variances.size,
      openExceptionsCount: Array.from(this.state.exceptions.values()).filter(
        (e) => e.status === 'OPEN',
      ).length,
    };
  }

  async resolveAgentMode(tenantId: string, payerId: string): Promise<AgentMode> {
    return this.graduation.resolveAgentMode(tenantId, payerId);
  }

  lineOutcomesFromRemit(remitLines: RemitLineEntity[] | undefined) {
    return (remitLines ?? []).map((l) => ({
      id: `RECON-LINE-${l.activityId}`,
      outcome: l.status,
    }));
  }

  buildAgentRecommendationForRecon(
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

  formatExceptionsForCase(recon: ReconciliationEntity) {
    const remittance = recon.remittanceId ? this.state.remittances.get(recon.remittanceId) : null;
    const caseRef = this.state.cases.get(recon.caseId);
    return this.state.exceptionsForRecon(recon.id).map((exc) =>
      formatExceptionForApi(exc, {
        caseRef,
        remitLines: remittance?.lines,
      }),
    );
  }

  async getRemittanceWorklist(
    tenantId = 'tenant-default',
    query?: RemittanceWorklistQueryDto,
  ) {
    if (this.repo.canPersist(tenantId)) {
      const ctx = await this.repo.loadWorklistContext(tenantId);
      for (const rem of ctx.remittances) this.state.remittances.set(rem.id, rem);
      for (const rec of ctx.reconciliations) this.state.reconciliations.set(rec.id, rec);
      for (const c of ctx.cases) this.state.cases.set(c.id, c);
      for (const v of ctx.variances) this.state.variances.set(v.id, v);
      for (const e of ctx.exceptions) this.state.exceptions.set(e.id, e);
      await this.varianceManager.materializeRoutedDenials(tenantId, ctx.variances);
      return this.attachWorklistContext(tenantId, ctx.remittances, query);
    }

    const list = Array.from(this.state.remittances.values()).filter(
      (r) =>
        !tenantId ||
        tenantId === 'tenant-default' ||
        r.tenantId === tenantId ||
        r.tenantId === 'tenant-default',
    );
    return this.attachWorklistContext(tenantId, list, query);
  }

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

  async getRemittanceById(id: string, tenantId = 'tenant-default'): Promise<RemittanceEntity> {
    if (this.repo.canPersist(tenantId)) {
      const fromDb = await this.repo.getRemittance(tenantId, id);
      if (fromDb) {
        this.state.remittances.set(fromDb.id, fromDb);
        return fromDb;
      }
    }
    const remittance = this.state.remittances.get(id);
    if (!remittance) {
      throw new NotFoundException(`Remittance ${id} not found.`);
    }
    return remittance;
  }

  async getCaseReconciliation(
    caseId: string,
    tenantId = 'tenant-default',
    loadReconFn?: (caseId: string, tenantId?: string) => Promise<ReconciliationEntity>,
  ) {
    const recon = loadReconFn
      ? await loadReconFn(caseId, tenantId)
      : await this.loadRecon(caseId, tenantId);
    const mode = await this.resolveAgentMode(tenantId, recon.payerId);
    return this.formatReconDetail(recon, mode);
  }

  async loadRecon(caseId: string, tenantId?: string): Promise<ReconciliationEntity> {
    return this.state.loadRecon(caseId, tenantId);
  }

  formatReconDetail(recon: ReconciliationEntity, mode?: AgentMode) {
    const remittance = recon.remittanceId ? this.state.remittances.get(recon.remittanceId) : null;
    const remitLines = remittance?.lines ?? [];
    const caseRef = this.state.cases.get(recon.caseId);
    const varianceCase = this.varianceManager.findVarianceForClaim(recon);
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

    return {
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
      remittance_number: remittance?.paymentReference ?? `REC-${recon.id}`,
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

  async attachWorklistContext(
    tenantId: string,
    remittances: RemittanceEntity[],
    query?: RemittanceWorklistQueryDto,
  ): Promise<any[]> {
    const results: any[] = [];
    const modeCache = new Map<string, AgentMode>();

    for (const rem of remittances) {
      const recon = Array.from(this.state.reconciliations.values()).find((r) => r.remittanceId === rem.id);
      const status = recon?.status ?? ReconStatus.UNMATCHED;
      const investigationStatus = recon?.investigationStatus ?? InvestigationStatus.NONE;
      const caseRef = recon ? this.state.cases.get(recon.caseId) : null;
      const varianceCase = recon ? this.varianceManager.findVarianceForClaim(recon) : null;
      const exceptionsForRecon = recon
        ? Array.from(this.state.exceptions.values()).filter(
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
        ? this.state.denialCaseByVarianceId.get(varianceCase.id) ?? null
        : null;

      const denialMeta = varianceCase
        ? this.state.denialMetaByVarianceId.get(varianceCase.id)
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
          ? this.state.denialMaterializationFailed.get(varianceCase.id) ?? null
          : null,
        denialMaterializationError: varianceCase
          ? this.state.denialMaterializationFailed.get(varianceCase.id) ?? null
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
