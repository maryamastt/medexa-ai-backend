import { Injectable } from '@nestjs/common';
import { BaseAgent } from '../../agents/services/base-agent';
import {
  ReconAgentDenialHandoff,
  ReconAgentInput,
  ReconAgentOutput,
  ReconAgentVarianceCase,
} from '../contracts/recon-agent.contracts';
import {
  CaseReference,
  ClaimSubmissionReference,
  ReconciliationEntity,
  ReconExceptionEntity,
  RemitLineEntity,
  RemittanceEntity,
  VarianceEntity,
} from '../entities/reconciliation.types';
import {
  AgentMode,
  InvestigationStatus,
  ReconExceptionKind,
  ReconExceptionStatus,
  RemitLineStatus,
  ReconStatus,
  SubmissionStatus,
  VarianceReasonCode,
  VarianceStatus,
} from '../enums';
import { AppealScoringService } from './appeal-scoring.service';
import { ExceptionGateService } from './exception-gate.service';
import { LineClassificationService } from './line-classification.service';
import { LineMatchingService } from './line-matching.service';
import { RollupService } from './rollup.service';
import { buildAgentInput, parseAgentOutput } from './recon-agent-payload';

/** @deprecated Prefer ReconAgentInput — kept for executeReconciliation adapter. */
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
  materialityToleranceAed?: number;
  hasOpenVariance?: boolean;
  /** Reuse open INVESTIGATING variance id on recompute (no duplicate rows). */
  existingOpenVariance?: VarianceEntity | null;
}

export interface ExecuteReconciliationResult {
  remittance: RemittanceEntity;
  reconciliation: ReconciliationEntity;
  lines: RemitLineEntity[];
  exceptions: ReconExceptionEntity[];
  variance: VarianceEntity | null;
  agentOutput: ReconAgentOutput;
}

function defaultMode(): AgentMode {
  const raw = (process.env.RECON_DEFAULT_AGENT_MODE ?? 'SHADOW').toUpperCase();
  if (raw === AgentMode.AUTONOMOUS) return AgentMode.AUTONOMOUS;
  if (raw === AgentMode.ASSIST) return AgentMode.ASSIST;
  return AgentMode.SHADOW;
}

function materialityDefault(): number {
  const n = Number(process.env.RECON_MATERIALITY_TOLERANCE_AED ?? '0');
  return Number.isFinite(n) ? n : 0;
}

/**
 * WP-79–86 Reconciliation Agent — pure JSON in/out.
 * No DB access, no DenialsModule, no agent-to-agent calls.
 */
@Injectable()
export class ReconciliationAgent extends BaseAgent {
  readonly agentKey = 'reconciliation' as const;

  constructor(
    private readonly matching: LineMatchingService,
    private readonly classification: LineClassificationService,
    private readonly rollup: RollupService,
    private readonly exceptionGate: ExceptionGateService,
    private readonly appealScoring: AppealScoringService,
  ) {
    super();
  }

  async run(input: Record<string, unknown>): Promise<Record<string, unknown>> {
    const typed = input as unknown as ReconAgentInput;
    return this.evaluate(typed) as unknown as Record<string, unknown>;
  }

  evaluate(input: ReconAgentInput): ReconAgentOutput {
    if (input.claim.submissionStatus !== SubmissionStatus.ACKNOWLEDGED) {
      return this.blockedOutput(
        input,
        'Claim not Acknowledged — ERA matching blocked (WP-79 precondition).',
      );
    }

    const now = new Date();
    const remitLines: RemitLineEntity[] = input.era.lines.map((l, idx) => ({
      id: `rline-${input.era.remittanceId}-${idx}`,
      tenantId: 'agent',
      remittanceId: input.era.remittanceId,
      activityId: l.activityId,
      code: l.code,
      netAed: l.netAed,
      paymentAmountAed: l.paymentAmountAed,
      varianceAed: Math.round((l.netAed - l.paymentAmountAed) * 100) / 100,
      denialCodeId: l.denialCodeId,
      adjustmentReason: l.adjustmentReason ?? null,
      status: RemitLineStatus.UNMATCHED,
      serviceLineId: null,
      quantity: l.quantity ?? null,
      type: l.type ?? null,
      start: l.start ?? null,
      createdAt: now,
    }));

    const serviceLines = input.claim.activities.map((a, idx) => ({
      id: `sline-${input.claim.caseId}-${idx}`,
      caseId: input.claim.caseId,
      activityId: a.activityId,
      code: a.code,
      netAed: a.netAed,
    }));

    const matched = this.matching.matchLines({
      remitLines,
      serviceLines,
      submissionStatus: SubmissionStatus.ACKNOWLEDGED,
    });

    const classified = this.classification.classifyLines({
      lines: matched.matchedLines,
      materialityToleranceAed: input.materialityToleranceAed ?? materialityDefault(),
    });

    const baseRecon: ReconciliationEntity = {
      id: `recon-${input.era.remittanceId}`,
      tenantId: 'agent',
      caseId: input.claim.caseId,
      claimId: input.claim.claimId,
      payerId: input.claim.payerId,
      billedAed: 0,
      paidAed: 0,
      varianceAed: 0,
      status: ReconStatus.UNMATCHED,
      postedAt: null,
      remittanceId: input.era.remittanceId,
      investigationStatus: InvestigationStatus.NONE,
      createdAt: now,
      updatedAt: now,
    };

    const rollup = this.rollup.calculateRollup({
      reconciliation: baseRecon,
      lines: classified.classifiedLines,
    });

    const priorOpen = (input.openExceptionActivityIds ?? []).map(
      (activityId): ReconExceptionEntity => ({
        id: `open-${activityId}`,
        tenantId: 'agent',
        reconciliationId: baseRecon.id,
        kind: ReconExceptionKind.EXTRA_REMIT_LINE,
        activityId,
        serviceLineId: null,
        remitLineId: null,
        status: ReconExceptionStatus.OPEN,
        resolutionKind: null,
        resolutionNotes: null,
        resolvedById: null,
        resolvedAt: null,
        createdAt: now,
        updatedAt: now,
      }),
    );

    const existingForScan: ReconExceptionEntity[] =
      input.existingExceptions && input.existingExceptions.length > 0
        ? input.existingExceptions.map((e, idx) => ({
            id: `existing-${idx}-${e.activityId}`,
            tenantId: 'agent',
            reconciliationId: baseRecon.id,
            kind: e.kind as ReconExceptionKind,
            activityId: e.activityId,
            serviceLineId: null,
            remitLineId: null,
            status: e.status as ReconExceptionStatus,
            resolutionKind: null,
            resolutionNotes: null,
            resolvedById: null,
            resolvedAt: null,
            createdAt: now,
            updatedAt: now,
          }))
        : priorOpen;

    const scan = this.exceptionGate.scanExceptions({
      reconciliation: baseRecon,
      remitLines: classified.classifiedLines,
      submittedServiceLines: serviceLines,
      existingExceptions: existingForScan,
      parseErrors: input.era.parseErrors ?? [],
      submissionStatus: SubmissionStatus.ACKNOWLEDGED,
    });

    const investigationStatus = scan.investigationStatus;
    const status = rollup.status;
    const gateClear =
      investigationStatus !== InvestigationStatus.OPEN && scan.totalOpenCount === 0;
    // WP-86: same gate as post — no variance/denial intents while investigation OPEN
    const varianceCase =
      gateClear
        ? this.buildVarianceCase(
            input,
            classified.classifiedLines,
            rollup.varianceAed,
            status,
          )
        : null;
    const denialHandoff = this.buildDenialHandoff(input, varianceCase);
    const shouldPost =
      status === ReconStatus.MATCHED && gateClear && !input.hasOpenVariance;

    const decision = this.decisionLabel(status, investigationStatus, varianceCase);
    const recommendedAction = this.recommendedAction(
      shouldPost,
      varianceCase,
      investigationStatus,
      denialHandoff,
    );
    const explanation = this.explain(
      rollup.billedAed,
      rollup.paidAed,
      rollup.varianceAed,
      status,
      classified.classifiedLines.length,
      scan.newExceptions.length,
      recommendedAction,
    );

    return {
      agentKey: 'reconciliation',
      decision,
      recommendedAction,
      explanation,
      confidence: investigationStatus === InvestigationStatus.OPEN ? 0.72 : 0.94,
      citedRuleIds: [
        'RECON-VR-79',
        'RECON-VR-80',
        'RECON-VR-81',
        'RECON-VR-82',
        'RECON-VR-83',
        'RECON-VR-84',
        'RECON-VR-85',
        'RECON-VR-86',
      ].filter((id) => {
          const wp = id.replace('RECON-VR-', 'WP-');
          if (wp === 'WP-86') return investigationStatus === InvestigationStatus.OPEN;
          if (wp === 'WP-84' || wp === 'WP-85') return Boolean(varianceCase);
          if (wp === 'WP-83') return shouldPost;
          return true;
        }),
      rollup: {
        billedAed: rollup.billedAed,
        paidAed: rollup.paidAed,
        varianceAed: rollup.varianceAed,
        status,
        investigationStatus,
      },
      lines: classified.classifiedLines.map((l) => ({
        activityId: l.activityId,
        status: l.status,
        netAed: l.netAed,
        paymentAmountAed: l.paymentAmountAed,
        varianceAed: l.varianceAed,
        denialCodeId: l.denialCodeId ?? null,
        serviceLineMatched: Boolean(l.serviceLineId),
      })),
      exceptions: scan.newExceptions.map((e) => ({
        kind: e.kind,
        activityId: e.activityId,
        status: e.status,
      })),
      actions: {
        shouldPost,
        varianceCase,
        denialHandoff,
      },
    };
  }

  /**
   * Entity graph → buildAgentInput → evaluate → parseAgentOutput → entities.
   */
  executeReconciliation(input: ExecuteReconciliationInput): ExecuteReconciliationResult {
    const mode = input.mode ?? defaultMode();
    const agentInput = buildAgentInput({
      mode,
      materialityToleranceAed: input.materialityToleranceAed ?? materialityDefault(),
      claimSubmission: input.claimSubmission,
      caseRef: input.caseRef,
      remittance: {
        ...input.remittance,
        lines: input.remitLines,
      },
      parseErrors: input.parseErrors,
      openExceptionActivityIds: (input.existingExceptions ?? [])
        .filter((e) => e.status === ReconExceptionStatus.OPEN)
        .map((e) => e.activityId)
        .filter((id): id is string => Boolean(id)),
      existingExceptions: input.existingExceptions,
      hasOpenVariance: input.hasOpenVariance ?? false,
      eraMeta: input.remittance.eraMeta ?? null,
    });

    const agentOutput = this.evaluate(agentInput);
    const parsed = parseAgentOutput({
      tenantId: input.tenantId,
      agentOutput,
      remittance: {
        ...input.remittance,
        lines: input.remitLines,
      },
      claimSubmission: input.claimSubmission,
      caseRef: input.caseRef,
      reconciliation: input.reconciliation,
      existingOpenVariance: input.existingOpenVariance,
      existingExceptions: input.existingExceptions,
    });

    return {
      remittance: parsed.remittance,
      reconciliation: parsed.reconciliation,
      lines: parsed.lines,
      exceptions: parsed.exceptions,
      variance: parsed.variance,
      agentOutput,
    };
  }

  private blockedOutput(input: ReconAgentInput, explanation: string): ReconAgentOutput {
    return {
      agentKey: 'reconciliation',
      decision: 'BLOCKED',
      recommendedAction: 'Hold — await Acknowledged claim submission',
      explanation,
      confidence: 1,
      citedRuleIds: ['RECON-VR-79'],
      rollup: {
        billedAed: 0,
        paidAed: 0,
        varianceAed: 0,
        status: ReconStatus.UNMATCHED,
        investigationStatus: InvestigationStatus.OPEN,
      },
      lines: [],
      exceptions: [
        {
          kind: ReconExceptionKind.PARSE_FAILURE,
          activityId: null,
          status: ReconExceptionStatus.OPEN,
        },
      ],
      actions: { shouldPost: false, varianceCase: null, denialHandoff: null },
    };
  }

  private buildVarianceCase(
    input: ReconAgentInput,
    lines: RemitLineEntity[],
    varianceAed: number,
    status: ReconStatus,
  ): ReconAgentVarianceCase | null {
    if (
      status !== ReconStatus.UNDERPAID &&
      status !== ReconStatus.SHORT_PAID
    ) {
      return null;
    }
    if (varianceAed <= 0 || input.hasOpenVariance) return null;

    const primary =
      lines.find((l) => l.denialCodeId) ??
      lines.find(
        (l) =>
          l.status === RemitLineStatus.UNDERPAID ||
          l.status === RemitLineStatus.SHORT_PAID,
      );
    const reasonCode = this.appealScoring.reasonCodeForLine(
      primary?.denialCodeId,
      primary?.adjustmentReason,
    );
    const denialCodeId = primary?.denialCodeId ?? null;
    return {
      amountAed: varianceAed,
      reasonCode,
      denialCodeId,
      reason:
        reasonCode === VarianceReasonCode.CONTRACTUAL_WRITE_OFF
          ? 'Contractual write-off — no appeal'
          : reasonCode === VarianceReasonCode.PAYER_ERROR
            ? 'Short-paid / payer error — investigate'
            : denialCodeId
              ? `Underpayment with denial code ${denialCodeId}`
              : 'Genuine underpayment shortfall',
    };
  }

  private buildDenialHandoff(
    input: ReconAgentInput,
    varianceCase: ReconAgentVarianceCase | null,
  ): ReconAgentDenialHandoff | null {
    if (!varianceCase) return null;
    if (varianceCase.reasonCode === VarianceReasonCode.CONTRACTUAL_WRITE_OFF) {
      return null;
    }
    const routeable =
      Boolean(varianceCase.denialCodeId) ||
      varianceCase.reasonCode === VarianceReasonCode.GENUINE_UNDERPAYMENT ||
      varianceCase.reasonCode === VarianceReasonCode.PAYER_ERROR;
    if (!routeable) return null;

    return {
      claimId: input.claim.claimId,
      caseId: input.claim.caseId,
      payerId: input.claim.payerId,
      amountAed: varianceCase.amountAed,
      denialCode: varianceCase.denialCodeId ?? 'PRCE-002',
      denialReason: varianceCase.reason,
      reasonCode: String(varianceCase.reasonCode),
      remittanceId: input.era.remittanceId,
    };
  }

  private decisionLabel(
    status: ReconStatus,
    investigation: InvestigationStatus,
    variance: ReconAgentVarianceCase | null,
  ): string {
    if (investigation === InvestigationStatus.OPEN) return 'INVESTIGATE';
    if (status === ReconStatus.MATCHED) return 'POST_PAYMENT';
    if (variance) return 'OPEN_VARIANCE';
    return String(status);
  }

  private recommendedAction(
    shouldPost: boolean,
    variance: ReconAgentVarianceCase | null,
    investigation: InvestigationStatus,
    denial: ReconAgentDenialHandoff | null,
  ): string {
    if (investigation === InvestigationStatus.OPEN) {
      return 'Investigate unmatched lines before posting';
    }
    if (shouldPost) return 'Post payment — claim fully matched';
    if (denial) {
      return `Open variance (${variance?.reasonCode}) and route to Denial Appeal`;
    }
    if (variance) return `Open variance case (${variance.reasonCode})`;
    return 'Review reconciliation rollup';
  }

  private explain(
    billed: number,
    paid: number,
    variance: number,
    status: ReconStatus,
    lineCount: number,
    exceptionCount: number,
    action: string,
  ): string {
    return (
      `ERA rollup: billed AED ${billed.toFixed(2)}, paid AED ${paid.toFixed(2)}, ` +
      `variance AED ${variance.toFixed(2)} → ${status} across ${lineCount} line(s)` +
      (exceptionCount ? `, ${exceptionCount} exception(s)` : '') +
      `. Recommended: ${action}.`
    );
  }
}
