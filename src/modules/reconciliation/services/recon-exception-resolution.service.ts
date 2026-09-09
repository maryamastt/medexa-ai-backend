import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  ResolveExceptionDto,
  ResolveExceptionResponseDto,
} from '../dto/resolve-exception.dto';
import {
  CaseReference,
  ReconciliationEntity,
  ReconExceptionEntity,
  RemittanceEntity,
  VarianceEntity,
} from '../entities/reconciliation.types';
import {
  AgentMode,
  InvestigationStatus,
  ReconExceptionKind,
  ReconExceptionResolutionKind,
  ReconExceptionStatus,
  SubmissionStatus,
} from '../enums';
import { coerceResolutionKind } from '../compat';
import { ExceptionGateService } from './exception-gate.service';
import { ReconciliationAgent } from './reconciliation-agent';
import { VarianceService } from './variance.service';
import { RemittanceAdjustmentLedgerService } from './remittance-adjustment-ledger.service';
import { ReconciliationRepository } from '../reconciliation.repository';
import { ReconStateService } from './recon-state.service';
import { ReconVarianceManagerService } from './recon-variance-manager.service';
import { ReconWorklistService } from './recon-worklist.service';
import { ReconExecutionService } from './recon-execution.service';

@Injectable()
export class ReconExceptionResolutionService {
  private readonly logger = new Logger(ReconExceptionResolutionService.name);

  constructor(
    private readonly state: ReconStateService,
    private readonly exceptionGate: ExceptionGateService,
    private readonly agent: ReconciliationAgent,
    private readonly varianceService: VarianceService,
    private readonly adjustmentLedger: RemittanceAdjustmentLedgerService,
    private readonly repo: ReconciliationRepository,
    private readonly varianceManager: ReconVarianceManagerService,
    private readonly worklist: ReconWorklistService,
    private readonly execution: ReconExecutionService,
  ) {}

  /**
   * WP-86 Get Exceptions for Claim
   */
  async getExceptions(caseId: string, tenantId = 'tenant-default') {
    const recon = await this.worklist.loadRecon(caseId, tenantId);
    return this.worklist.formatExceptionsForCase(recon);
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
    const recon = await this.worklist.loadRecon(caseId, tenantId);
    const exception = this.state.exceptions.get(exceptionId);

    if (!exception || exception.reconciliationId !== recon.id) {
      throw new NotFoundException(`Exception ${exceptionId} not found for case ${caseId}.`);
    }

    const allExceptions = Array.from(this.state.exceptions.values()).filter(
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
      const remittance = recon.remittanceId ? this.state.remittances.get(recon.remittanceId) : null;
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

    this.state.exceptions.set(exceptionId, result.resolvedException);
    recon.investigationStatus = result.updatedInvestigationStatus;
    this.state.reconciliations.set(recon.id, recon);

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
      const openAfter = this.state.exceptionsForRecon(recon.id).filter(
        (e) => e.status === ReconExceptionStatus.OPEN,
      ).length;
      if (openAfter === 0) {
        recon.investigationStatus = InvestigationStatus.RESOLVED;
        this.state.reconciliations.set(recon.id, recon);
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
    this.state.audits.push(auditPayload);
    if (this.repo.canPersist(tenantId)) {
      await this.repo.appendReconAudit(tenantId, auditPayload);
    }
    this.state.emitReconEvent('reconciliation.exception.resolved', tenantId, auditPayload);

    return {
      exceptionId,
      status: result.resolvedException.status,
      resolutionKind: String(result.resolvedException.resolutionKind),
      resolvedAt: result.resolvedException.resolvedAt?.toISOString() ?? new Date().toISOString(),
      reconciliationInvestigationStatus: result.updatedInvestigationStatus,
      ...handoffPayload,
    };
  }

  hasUnpaidActivityResolution(reconciliationId: string): boolean {
    return this.state.exceptionsForRecon(reconciliationId).some(
      (e) =>
        e.status === ReconExceptionStatus.RESOLVED &&
        coerceResolutionKind(String(e.resolutionKind ?? '')) ===
          ReconExceptionResolutionKind.UNPAID_ACTIVITY,
    );
  }

  hasDataDiscrepancyResolution(reconciliationId: string): boolean {
    return this.state.exceptionsForRecon(reconciliationId).some(
      (e) =>
        e.status === ReconExceptionStatus.RESOLVED &&
        coerceResolutionKind(String(e.resolutionKind ?? '')) ===
          ReconExceptionResolutionKind.DATA_DISCREPANCY,
    );
  }

  collectUnpaidMissingLinesFromExceptions(
    caseRef: CaseReference,
    reconciliationId: string,
  ): Array<{ serviceLineId: string; activityId: string; netAed: number }> {
    const resolvedUnpaidMissing = this.state.exceptionsForRecon(reconciliationId).filter(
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
  applyCorrelatedMissingLineLink(
    recon: ReconciliationEntity,
    exception: ReconExceptionEntity,
    eraActivityId: string,
  ) {
    const remittance = recon.remittanceId ? this.state.remittances.get(recon.remittanceId) : null;
    const caseRef = this.state.cases.get(recon.caseId);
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
    this.state.remittances.set(remittance.id, { ...remittance, lines });
  }

  /** When a missing billed line is linked to an ERA line, clear the sibling ExtraRemitLine exception. */
  resolveCorrelatedExtraException(
    recon: ReconciliationEntity,
    eraActivityId: string,
    actorId: string,
    notes?: string,
  ) {
    const allExceptions = this.state.exceptionsForRecon(recon.id);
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
    this.state.exceptions.set(extra.id, result.resolvedException);
    recon.investigationStatus = result.updatedInvestigationStatus;
    this.state.reconciliations.set(recon.id, recon);
  }

  /**
   * WP-86: after investigation gate clears, re-match/classify/rollup; UnpaidActivity → variance + Denials.
   */
  async recomputeAfterException(
    recon: ReconciliationEntity,
    tenantId: string,
    actorId: string,
  ): Promise<Partial<ResolveExceptionResponseDto>> {
    const remittance = recon.remittanceId ? this.state.remittances.get(recon.remittanceId) : null;
    let caseRef = this.state.cases.get(recon.caseId);
    if (!remittance || !caseRef) return {};

    if (!(caseRef.serviceLines ?? []).length && this.repo.canPersist(tenantId)) {
      const loaded = await this.repo.findReconciliation(tenantId, recon.caseId);
      if (loaded?.caseRef) {
        caseRef = loaded.caseRef;
        this.state.cases.set(caseRef.id, caseRef);
      }
    }

    const unpaidActivityResolved = this.hasUnpaidActivityResolution(recon.id);
    const dataDiscrepancyResolved = this.hasDataDiscrepancyResolution(recon.id);
    const resolvedCorrelated = this.state.exceptionsForRecon(recon.id).filter(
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
        this.state.cases.set(caseRef.id, caseRef);
      }
    }

    const submission = this.state.submissions.get(recon.claimId) ?? {
      id: `sub-${recon.claimId}`,
      tenantId,
      caseId: recon.caseId,
      claimId: recon.claimId,
      payerId: recon.payerId,
      submissionStatus: SubmissionStatus.ACKNOWLEDGED,
    };

    const mode = await this.execution.resolveAgentMode(tenantId, recon.payerId);
    const autonomous = mode === AgentMode.AUTONOMOUS;
    const existingOpenVariance = this.varianceManager.findOpenVarianceForRecon(recon.id);
    const materialityToleranceAed = await this.state.resolveMaterialityTolerance(tenantId);

    const agentResult = this.agent.executeReconciliation({
      tenantId,
      remittance,
      remitLines: remittance.lines ?? [],
      claimSubmission: submission,
      caseRef,
      mode,
      materialityToleranceAed,
      reconciliation: recon,
      existingExceptions: Array.from(this.state.exceptions.values()).filter(
        (e) => e.reconciliationId === recon.id,
      ),
      hasOpenVariance: Boolean(existingOpenVariance),
      existingOpenVariance,
    });

    this.state.remittances.set(agentResult.remittance.id, agentResult.remittance);
    this.state.reconciliations.set(recon.id, {
      ...agentResult.reconciliation,
      id: recon.id,
      dataIssueFlag: dataDiscrepancyResolved ? true : recon.dataIssueFlag,
      dataIssueNotes: dataDiscrepancyResolved
        ? this.state.exceptionsForRecon(recon.id)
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
            ...this.state.reconciliations.get(recon.id)!,
            id: recon.id,
          },
          exceptions: agentResult.exceptions,
          variance: null,
          caseRef,
          agentOutput: agentResult.agentOutput,
        });
      }
      const flaggedRecon = this.state.reconciliations.get(recon.id)!;
      this.state.emitReconEvent('reconciliation.data_issue.flagged', tenantId, {
        reconciliationId: recon.id,
        claimId: recon.claimId,
        notes: flaggedRecon.dataIssueNotes,
      });
      return { data_issue_flag: true };
    }

    let variance: VarianceEntity | null = null;
    if (autonomous && agentResult.variance) {
      variance = agentResult.variance;
      this.state.variances.set(variance.id, variance);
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
      const duplicate = this.state.exceptionsForRecon(recon.id).some(
        (prior) => `${prior.kind}:${prior.activityId ?? ''}` === key,
      );
      if (!duplicate) {
        this.state.exceptions.set(ex.id, ex);
      }
    }

    const openExceptionCount = this.state.countOpenExceptions(recon.id);
    if (openExceptionCount === 0) {
      this.state.reconciliations.set(recon.id, {
        ...this.state.reconciliations.get(recon.id)!,
        investigationStatus: InvestigationStatus.RESOLVED,
      });
    }

    const missingLines = this.collectUnpaidMissingLinesFromExceptions(caseRef, recon.id);

    if (missingLines.length > 0) {
      const resolvedUnpaidMissing = this.state.exceptionsForRecon(recon.id).filter(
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
        existingOpenVariance: this.varianceManager.findOpenVarianceForRecon(recon.id),
        openExceptionCount: 0,
      });
      return this.varianceManager.commitFlagVarianceResult(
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

    await this.execution.applyAgentSideEffects({
      autonomous,
      tenantId,
      agentOutput: agentResult.agentOutput,
      variance,
      caseRef,
      reconciliation: {
        ...agentResult.reconciliation,
        id: recon.id,
        dataIssueFlag: this.state.reconciliations.get(recon.id)?.dataIssueFlag,
      },
    });

    return {};
  }
}
