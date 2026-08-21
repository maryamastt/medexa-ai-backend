import { Injectable, Logger } from '@nestjs/common';
import { BaseAgent } from '../../agents/services/base-agent';
import {
  CaseReference,
  ClaimSubmissionReference,
  ReconciliationEntity,
  ReconExceptionEntity,
  RemitLineEntity,
  RemittanceEntity,
  VarianceEntity,
} from '../entities/reconciliation.types';
import { AgentMode, InvestigationStatus, ReconStatus } from '../enums';
import { ExceptionGateService } from './exception-gate.service';
import { LineClassificationService } from './line-classification.service';
import { LineMatchingService } from './line-matching.service';
import { PaymentPostingService } from './payment-posting.service';
import { RollupService } from './rollup.service';
import { VarianceService } from './variance.service';

export interface ReconciliationRunInput {
  tenantId: string;
  remittance: RemittanceEntity;
  remitLines: RemitLineEntity[];
  claimSubmission: ClaimSubmissionReference;
  caseRef: CaseReference;
  mode?: AgentMode;
  actorId?: string;
  materialityToleranceAed?: number;
  parseErrors?: string[];
  existingExceptions?: ReconExceptionEntity[];
  existingOpenVariance?: VarianceEntity | null;
}

export interface ReconciliationRunResult {
  agentKey: string;
  remittance: RemittanceEntity;
  reconciliation: ReconciliationEntity;
  lines: RemitLineEntity[];
  exceptions: ReconExceptionEntity[];
  variance?: VarianceEntity | null;
  rollup: {
    billedAed: number;
    paidAed: number;
    varianceAed: number;
    status: ReconStatus;
  };
  investigationStatus: InvestigationStatus;
  exceptionsCount: number;
  autoPosted: boolean;
  autoFlagged: boolean;
  explanation: string;
}

function isAutonomous(mode?: AgentMode): boolean {
  return mode === AgentMode.AUTONOMOUS || mode === AgentMode.AUTOMATIC;
}

/**
 * Deterministic Payment Reconciliation Agent (WP-79 – WP-86 / SOW Group I):
 * Authoritative settlement engine for inbound electronic remittance advices.
 * Rules and mathematical formulas decide matching and status; LLMs explain/draft only.
 */
@Injectable()
export class ReconciliationAgent extends BaseAgent {
  readonly agentKey = 'reconciliation';
  private readonly logger = new Logger(ReconciliationAgent.name);

  constructor(
    private readonly matchingService: LineMatchingService,
    private readonly classificationService: LineClassificationService,
    private readonly rollupService: RollupService,
    private readonly exceptionGate: ExceptionGateService,
    private readonly paymentPosting: PaymentPostingService,
    private readonly varianceService: VarianceService,
  ) {
    super();
  }

  async run(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const runInput = input as unknown as ReconciliationRunInput;
    const result = this.executeReconciliation(runInput);
    return result as unknown as Record<string, unknown>;
  }

  executeReconciliation(input: ReconciliationRunInput): ReconciliationRunResult {
    this.logger.log(`Executing Reconciliation Agent for claim ${input.claimSubmission.claimId}`);

    const matchingResult = this.matchingService.matchLines({
      remitLines: input.remitLines,
      serviceLines: input.caseRef.serviceLines ?? [],
      submissionStatus: input.claimSubmission.submissionStatus,
    });

    const classificationResult = this.classificationService.classifyLines({
      lines: matchingResult.matchedLines,
      materialityToleranceAed: input.materialityToleranceAed,
    });

    const remittance: RemittanceEntity = {
      ...input.remittance,
      lines: classificationResult.classifiedLines,
    };

    const initialRecon: ReconciliationEntity = {
      id: `recon-${input.remittance.id}`,
      tenantId: input.tenantId,
      caseId: input.caseRef.id,
      claimId: input.claimSubmission.claimId,
      payerId: input.claimSubmission.payerId,
      billedAed: 0,
      paidAed: 0,
      varianceAed: 0,
      status: ReconStatus.UNMATCHED,
      investigationStatus: InvestigationStatus.NONE,
      remittanceId: input.remittance.id,
      createdAt: new Date(),
      updatedAt: new Date(),
      remittance,
    };

    const rollupResult = this.rollupService.calculateRollup({
      reconciliation: initialRecon,
      lines: classificationResult.classifiedLines,
    });

    const exceptionsResult = this.exceptionGate.scanExceptions({
      reconciliation: initialRecon,
      remitLines: classificationResult.classifiedLines,
      submittedServiceLines: input.caseRef.serviceLines ?? [],
      parseErrors: input.parseErrors,
      existingExceptions: input.existingExceptions,
      submissionStatus: input.claimSubmission.submissionStatus,
    });

    const reconciliation: ReconciliationEntity = {
      ...initialRecon,
      billedAed: rollupResult.billedAed,
      paidAed: rollupResult.paidAed,
      varianceAed: rollupResult.varianceAed,
      status: rollupResult.status,
      investigationStatus: exceptionsResult.investigationStatus,
      remittance,
      exceptions: exceptionsResult.newExceptions,
      updatedAt: new Date(),
    };

    const gateClear = reconciliation.investigationStatus !== InvestigationStatus.OPEN;
    let autoPosted = false;
    let autoFlagged = false;
    let variance: VarianceEntity | null = null;

    if (isAutonomous(input.mode) && gateClear) {
      if (reconciliation.status === ReconStatus.MATCHED) {
        const postingResult = this.paymentPosting.postPayment({
          reconciliation,
          caseRef: input.caseRef,
          reviewerId: input.actorId ?? 'agent:autonomous',
          note: 'Auto-posted by autonomous reconciliation agent',
        });
        reconciliation.postedAt = postingResult.postedAt;
        autoPosted = true;
      } else if (
        reconciliation.status === ReconStatus.UNDERPAID ||
        reconciliation.status === ReconStatus.SHORT_PAID
      ) {
        const flagResult = this.varianceService.flagVariance({
          reconciliation,
          remitLines: classificationResult.classifiedLines,
          caseRef: input.caseRef,
          reviewerId: input.actorId ?? 'agent:autonomous',
          existingOpenVariance: input.existingOpenVariance,
        });
        variance = flagResult.variance;
        autoFlagged = true;
      }
    }

    const explanation = this.buildExplanation({
      claimId: input.claimSubmission.claimId,
      rollup: rollupResult,
      exceptionsCount: exceptionsResult.totalOpenCount,
      autoPosted,
      autoFlagged,
    });

    return {
      agentKey: this.agentKey,
      remittance,
      reconciliation,
      lines: classificationResult.classifiedLines,
      exceptions: exceptionsResult.newExceptions,
      variance,
      rollup: rollupResult,
      investigationStatus: exceptionsResult.investigationStatus,
      exceptionsCount: exceptionsResult.totalOpenCount,
      autoPosted,
      autoFlagged,
      explanation,
    };
  }

  private buildExplanation(params: {
    claimId: string;
    rollup: { billedAed: number; paidAed: number; varianceAed: number; status: ReconStatus };
    exceptionsCount: number;
    autoPosted: boolean;
    autoFlagged: boolean;
  }): string {
    const { claimId, rollup, exceptionsCount, autoPosted, autoFlagged } = params;
    if (rollup.status === ReconStatus.MATCHED) {
      return `Claim ${claimId} reconciled cleanly. Billed: ${rollup.billedAed} AED, Paid: ${rollup.paidAed} AED (Variance: 0.00 AED). ${
        autoPosted ? 'Payment automatically posted.' : 'Ready for payment posting sign-off.'
      }`;
    }
    if (exceptionsCount > 0) {
      return `Claim ${claimId} has ${exceptionsCount} open unmatched line exception(s). Investigation gate is OPEN; payment posting is locked until exceptions are triaged.`;
    }
    if (autoFlagged) {
      return `Claim ${claimId} auto-flagged as '${rollup.status}'. Billed: ${rollup.billedAed} AED, Paid: ${rollup.paidAed} AED, Variance: ${rollup.varianceAed} AED.`;
    }
    return `Claim ${claimId} rolled up with status '${rollup.status}'. Billed: ${rollup.billedAed} AED, Paid: ${rollup.paidAed} AED, Total Variance: ${rollup.varianceAed} AED.`;
  }
}
