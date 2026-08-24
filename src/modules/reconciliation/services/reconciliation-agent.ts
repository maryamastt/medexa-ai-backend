import { Injectable } from '@nestjs/common';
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
import { RollupService } from './rollup.service';

export interface ExecuteReconciliationInput {
  tenantId: string;
  remittance: RemittanceEntity;
  remitLines: RemitLineEntity[];
  claimSubmission: ClaimSubmissionReference;
  caseRef: CaseReference;
  mode?: AgentMode;
  parseErrors?: string[];
  existingExceptions?: ReconExceptionEntity[];
  reconciliation?: ReconciliationEntity;
}

export interface ExecuteReconciliationResult {
  remittance: RemittanceEntity;
  reconciliation: ReconciliationEntity;
  lines: RemitLineEntity[];
  exceptions: ReconExceptionEntity[];
  variance: VarianceEntity | null;
}

@Injectable()
export class ReconciliationAgent extends BaseAgent {
  readonly agentKey = 'reconciliation';

  constructor(
    private readonly matching: LineMatchingService,
    private readonly classification: LineClassificationService,
    private readonly rollup: RollupService,
    private readonly exceptionGate: ExceptionGateService,
  ) {
    super();
  }

  async run(input: Record<string, unknown>) {
    return { agentKey: this.agentKey, input, stub: true };
  }

  /**
   * WP-80..82 + WP-86 scan: match → classify → rollup → exception gate.
   * Group K / POST /v1/rules/evaluate is not used here. Line status is
   * ERA arithmetic only (WP-79–86). WorkflowStep has no Reconciliation value.
   */
  executeReconciliation(
    input: ExecuteReconciliationInput,
  ): ExecuteReconciliationResult {
    const matched = this.matching.matchLines({
      remitLines: input.remitLines,
      serviceLines: input.caseRef.serviceLines ?? [],
      submissionStatus: input.claimSubmission.submissionStatus,
    });

    const classified = this.classification.classifyLines({
      lines: matched.matchedLines,
    });

    const remittance: RemittanceEntity = {
      ...input.remittance,
      lines: classified.classifiedLines,
      updatedAt: new Date(),
    };

    const baseRecon: ReconciliationEntity =
      input.reconciliation ??
      ({
        id: `recon-${input.remittance.id}`,
        tenantId: input.tenantId,
        caseId: input.claimSubmission.caseId,
        claimId: input.claimSubmission.claimId,
        payerId: input.claimSubmission.payerId,
        billedAed: 0,
        paidAed: 0,
        varianceAed: 0,
        status: ReconStatus.UNMATCHED,
        postedAt: null,
        remittanceId: remittance.id,
        investigationStatus: InvestigationStatus.NONE,
        createdAt: remittance.createdAt,
        updatedAt: remittance.updatedAt,
      } as ReconciliationEntity);

    const rollup = this.rollup.calculateRollup({
      reconciliation: baseRecon,
      lines: classified.classifiedLines,
    });

    const scan = this.exceptionGate.scanExceptions({
      reconciliation: baseRecon,
      remitLines: classified.classifiedLines,
      submittedServiceLines: input.caseRef.serviceLines ?? [],
      existingExceptions: input.existingExceptions,
      parseErrors: input.parseErrors,
      submissionStatus: input.claimSubmission.submissionStatus,
    });

    const reconciliation: ReconciliationEntity = {
      ...baseRecon,
      billedAed: rollup.billedAed,
      paidAed: rollup.paidAed,
      varianceAed: rollup.varianceAed,
      status: rollup.status,
      remittanceId: remittance.id,
      investigationStatus: scan.investigationStatus,
      updatedAt: new Date(),
      remittance,
    };

    const exceptions = [
      ...(input.existingExceptions ?? []).filter(
        (e) => e.reconciliationId === reconciliation.id,
      ),
      ...scan.newExceptions,
    ];

    return {
      remittance,
      reconciliation,
      lines: classified.classifiedLines,
      exceptions,
      variance: null,
    };
  }
}
