import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import {
  CaseReference,
  ReconciliationEntity,
  RemitLineEntity,
  VarianceEntity,
} from '../entities/reconciliation.types';
import {
  PaymentStatus,
  RemitLineStatus,
  VarianceReasonCode,
  VarianceStatus,
} from '../enums';
import { AppealScoringService, PriorityScoreBreakdown } from './appeal-scoring.service';
import { ExceptionGateService } from './exception-gate.service';

export interface FlagVarianceInput {
  reconciliation: ReconciliationEntity;
  remitLines: RemitLineEntity[];
  caseRef: CaseReference;
  reviewerId?: string;
  reasonCode?: VarianceReasonCode;
  reasoning?: string;
  ownerId?: string;
  ownerDisplayName?: string;
  dueDate?: Date | string;
  existingOpenVariance?: VarianceEntity | null;
  payerApprovalRate?: number | null;
  appealWindowDays?: number;
  openExceptionCount?: number;
}

export interface RouteToAppealResult {
  routedVariance: VarianceEntity;
  denialCaseId: string;
  appealId: string;
  priorityScore: PriorityScoreBreakdown;
  appealDeadline: Date;
}

export interface FlagVarianceResult {
  variance: VarianceEntity;
  updatedCase: CaseReference;
  appealHandoff?: RouteToAppealResult | null;
  auditPayload: Record<string, unknown>;
}

export interface UnpaidMissingLineInput {
  serviceLineId: string;
  activityId: string;
  netAed: number;
}

export interface FlagUnpaidMissingLinesInput {
  reconciliation: ReconciliationEntity;
  caseRef: CaseReference;
  missingLines: UnpaidMissingLineInput[];
  reviewerId?: string;
  reasoning?: string;
  existingOpenVariance?: VarianceEntity | null;
  payerApprovalRate?: number | null;
  appealWindowDays?: number;
  openExceptionCount?: number;
}

export interface ResolveVarianceInput {
  variance: VarianceEntity;
  resolution: VarianceStatus;
  resolvedAed?: number;
  notes?: string;
  actorId?: string;
}

export interface ResolveVarianceResult {
  resolvedVariance: VarianceEntity;
  auditPayload: Record<string, unknown>;
}

/**
 * WP-84 Disputed Variance Management & WP-85 Automated Appeal Handoff:
 * Aggregates line shortfalls into a single dispute case, enforces write-off exclusions,
 * and automatically hands genuine underpayments to the Denial Appeal Agent with priority scoring.
 */
@Injectable()
export class VarianceService {
  private readonly logger = new Logger(VarianceService.name);

  constructor(
    private readonly exceptionGate: ExceptionGateService,
    private readonly appealScoring: AppealScoringService,
  ) {}

  flagVariance(input: FlagVarianceInput): FlagVarianceResult {
    // 1. WP-86 Hard Investigation Gate
    this.exceptionGate.assertGateCleared(
      input.reconciliation,
      input.openExceptionCount ?? 0,
    );

    // 2. Uniqueness: At most one Open (INVESTIGATING) variance per reconciliation
    if (input.existingOpenVariance && input.existingOpenVariance.status === VarianceStatus.INVESTIGATING) {
      throw new BadRequestException(
        `Reconciliation ${input.reconciliation.id} already has an open investigating variance (${input.existingOpenVariance.id}).`,
      );
    }

    // 3. Aggregate all shortfall lines
    const shortfallLines = input.remitLines.filter(
      (l) => l.status === RemitLineStatus.UNDERPAID || l.status === RemitLineStatus.SHORT_PAID,
    );

    if (shortfallLines.length === 0) {
      throw new BadRequestException(
        'No underpaid or short-paid remit lines to flag. Unmatched variance (missing/extra ERA line) must be resolved via exception investigation first.',
      );
    }

    let totalShortfallAed = 0;
    for (const line of shortfallLines) {
      totalShortfallAed += line.netAed - line.paymentAmountAed;
    }
    totalShortfallAed = Math.round(totalShortfallAed * 100) / 100;

    // 4. Determine Primary Denial Code & Reason Code
    const primaryLine = shortfallLines[0];
    const resolvedReasonCode =
      input.reasonCode ??
      this.appealScoring.reasonCodeForLine(primaryLine.denialCodeId, primaryLine.adjustmentReason);

    const now = new Date();
    const windowDays = input.appealWindowDays ?? 30;
    const defaultDueDate = new Date(now.getTime() + windowDays * 24 * 60 * 60 * 1000);
    const finalDueDate = input.dueDate ? new Date(input.dueDate) : defaultDueDate;

    const varianceId = randomUUID();

    let variance: VarianceEntity = {
      id: varianceId,
      tenantId: input.reconciliation.tenantId,
      reconciliationId: input.reconciliation.id,
      remitLineId: primaryLine.id,
      serviceLineId: primaryLine.serviceLineId ?? null,
      amountAed: totalShortfallAed,
      denialCodeId: primaryLine.denialCodeId ?? null,
      reason: input.reasoning ?? resolvedReasonCode,
      reasonCode: resolvedReasonCode,
      // WP-84: flag opens Investigating; WrittenOff/Recovered are resolve outcomes.
      status: VarianceStatus.INVESTIGATING,
      ownerId: input.ownerId ?? null,
      ownerDisplayName: input.ownerDisplayName ?? null,
      dueAt: finalDueDate,
      resolvedAed: null,
      resolvedAt: null,
      routedToAppeal: false,
      appealId: null,
      createdAt: now,
      updatedAt: now,
    };

    // 5. WP-85: route denial-coded (or reviewer-named PayerError) shortfalls
    let appealHandoff: RouteToAppealResult | null = null;
    if (resolvedReasonCode !== VarianceReasonCode.CONTRACTUAL_WRITE_OFF) {
      appealHandoff = this.routeToAppeal({
        variance,
        reconciliation: input.reconciliation,
        payerApprovalRate: input.payerApprovalRate,
        windowDays,
      });
      variance = appealHandoff.routedVariance;
      if (!variance.routedToAppeal) {
        appealHandoff = null;
      }
    }

    // 6. Mutate Case paymentStatus to PartiallyPaid or Denied
    const targetPaymentStatus =
      input.reconciliation.paidAed > 0 ? PaymentStatus.PARTIALLY_PAID : PaymentStatus.DENIED;

    const updatedCase: CaseReference = {
      ...input.caseRef,
      paymentStatus: targetPaymentStatus,
    };

    const auditPayload = {
      tenantId: input.reconciliation.tenantId,
      caseId: input.caseRef.id,
      claimId: input.reconciliation.claimId,
      actor: input.reviewerId ?? 'system:reconciliation-agent',
      action: 'VARIANCE_FLAGGED',
      detail: `Variance of ${totalShortfallAed} AED flagged for claim ${input.reconciliation.claimId}. Reason: ${resolvedReasonCode}. Routed to appeal: ${variance.routedToAppeal}`,
      timestamp: now.toISOString(),
    };

    return {
      variance,
      updatedCase,
      appealHandoff,
      auditPayload,
    };
  }

  /** WP-86 UnpaidActivity: billed line absent from ERA → full-billed variance, route to Denials. */
  flagUnpaidMissingLines(input: FlagUnpaidMissingLinesInput): FlagVarianceResult {
    this.exceptionGate.assertGateCleared(
      input.reconciliation,
      input.openExceptionCount ?? 0,
    );

    if (input.existingOpenVariance && input.existingOpenVariance.status === VarianceStatus.INVESTIGATING) {
      throw new BadRequestException(
        `Reconciliation ${input.reconciliation.id} already has an open investigating variance (${input.existingOpenVariance.id}).`,
      );
    }

    const lines = input.missingLines.filter((l) => l.netAed > 0);
    if (lines.length === 0) {
      throw new BadRequestException('No billed service lines to flag as unpaid missing remit lines.');
    }

    let totalShortfallAed = 0;
    for (const line of lines) {
      totalShortfallAed += line.netAed;
    }
    totalShortfallAed = Math.round(totalShortfallAed * 100) / 100;

    const primaryLine = lines[0];
    const resolvedReasonCode = VarianceReasonCode.GENUINE_UNDERPAYMENT;
    const now = new Date();
    const windowDays = input.appealWindowDays ?? 30;
    const defaultDueDate = new Date(now.getTime() + windowDays * 24 * 60 * 60 * 1000);

    const varianceId = randomUUID();
    let variance: VarianceEntity = {
      id: varianceId,
      tenantId: input.reconciliation.tenantId,
      reconciliationId: input.reconciliation.id,
      remitLineId: null,
      serviceLineId: primaryLine.serviceLineId,
      amountAed: totalShortfallAed,
      denialCodeId: null,
      reason:
        input.reasoning ??
        `Confirmed unpaid activity (missing remit line${lines.length > 1 ? 's' : ''})`,
      reasonCode: resolvedReasonCode,
      status: VarianceStatus.INVESTIGATING,
      ownerId: null,
      ownerDisplayName: null,
      dueAt: defaultDueDate,
      resolvedAed: null,
      resolvedAt: null,
      routedToAppeal: false,
      appealId: null,
      createdAt: now,
      updatedAt: now,
    };

    const appealHandoff = this.routeToAppeal({
      variance,
      reconciliation: input.reconciliation,
      payerApprovalRate: input.payerApprovalRate,
      windowDays,
    });
    variance = appealHandoff.routedVariance;

    const targetPaymentStatus =
      input.reconciliation.paidAed > 0 ? PaymentStatus.PARTIALLY_PAID : PaymentStatus.DENIED;

    const updatedCase: CaseReference = {
      ...input.caseRef,
      paymentStatus: targetPaymentStatus,
    };

    const auditPayload = {
      tenantId: input.reconciliation.tenantId,
      caseId: input.caseRef.id,
      claimId: input.reconciliation.claimId,
      actor: input.reviewerId ?? 'system:reconciliation-agent',
      action: 'VARIANCE_FLAGGED',
      detail: `Unpaid missing remit variance of ${totalShortfallAed} AED flagged for claim ${input.reconciliation.claimId}. Routed to appeal: ${variance.routedToAppeal}`,
      timestamp: now.toISOString(),
    };

    return {
      variance,
      updatedCase,
      appealHandoff: variance.routedToAppeal ? appealHandoff : null,
      auditPayload,
    };
  }

  routeToAppeal(params: {
    variance: VarianceEntity;
    reconciliation: ReconciliationEntity;
    payerApprovalRate?: number | null;
    windowDays?: number;
  }): RouteToAppealResult {
    let { variance, reconciliation, payerApprovalRate, windowDays = 30 } = params;

    // Idempotency check — only when a real appeal UUID is already linked
    if (variance.routedToAppeal && variance.appealId) {
      return {
        routedVariance: variance,
        denialCaseId: '',
        appealId: variance.appealId,
        priorityScore: { total: 0, urgency: 0, value: 0, winnability: 0 },
        appealDeadline: variance.dueAt ?? new Date(),
      };
    }

    // Exclusion: contractual write-offs never appeal (nothing to recover)
    if (variance.reasonCode === VarianceReasonCode.CONTRACTUAL_WRITE_OFF) {
      this.logger.log(
        `Contractual write-off variance ${variance.id} excluded from appeal routing ($0 recovery).`,
      );
      return {
        routedVariance: variance,
        denialCaseId: '',
        appealId: '',
        priorityScore: { total: 0, urgency: 0, value: 0, winnability: 0 },
        appealDeadline: variance.dueAt ?? new Date(),
      };
    }

    // WP-85: denial-coded shortfalls route as-is. No CARC → only PayerError /
    // GenuineUnderpayment get dictionary PRCE-002; Short-paid with no reason stays unrouted.
    let denialCode = variance.denialCodeId?.trim() || '';
    if (!denialCode) {
      if (
        variance.reasonCode !== VarianceReasonCode.PAYER_ERROR &&
        variance.reasonCode !== VarianceReasonCode.GENUINE_UNDERPAYMENT
      ) {
        return {
          routedVariance: variance,
          denialCaseId: '',
          appealId: '',
          priorityScore: { total: 0, urgency: 0, value: 0, winnability: 0 },
          appealDeadline: variance.dueAt ?? new Date(),
        };
      }
      denialCode = 'PRCE-002';
    }

    // Calculate days remaining
    const now = new Date();
    const deadline = variance.dueAt ?? new Date(now.getTime() + windowDays * 24 * 60 * 60 * 1000);
    const msRemaining = deadline.getTime() - now.getTime();
    const daysRemaining = Math.max(0, Math.ceil(msRemaining / (1000 * 60 * 60 * 24)));

    // Calculate Priority Score
    const priorityScore = this.appealScoring.calculateScore({
      amountAed: variance.amountAed,
      daysRemaining,
      windowDays,
      payerApprovalRate,
    });

    const routedVariance: VarianceEntity = {
      ...variance,
      denialCodeId: denialCode,
      routedToAppeal: true,
      appealId: variance.appealId ?? null,
      updatedAt: now,
    };

    this.logger.log(
      `Marked variance ${variance.id} for appeal routing (Priority: ${priorityScore.total}/100) for claim ${reconciliation.claimId}`,
    );

    return {
      routedVariance,
      denialCaseId: '',
      appealId: '',
      priorityScore,
      appealDeadline: deadline,
    };
  }

  resolveVariance(input: ResolveVarianceInput): ResolveVarianceResult {
    if (input.variance.status !== VarianceStatus.INVESTIGATING) {
      throw new BadRequestException(
        `Variance ${input.variance.id} is ${input.variance.status}, not Investigating.`,
      );
    }
    if (
      input.resolution !== VarianceStatus.RECOVERED &&
      input.resolution !== VarianceStatus.WRITTEN_OFF
    ) {
      throw new BadRequestException(`Invalid resolution=${input.resolution}`);
    }
    const now = new Date();
    const resolvedAed = input.resolution === VarianceStatus.RECOVERED ? (input.resolvedAed ?? input.variance.amountAed) : 0.0;

    const resolvedVariance: VarianceEntity = {
      ...input.variance,
      status: input.resolution,
      resolvedAed,
      resolvedAt: now,
      updatedAt: now,
    };

    const auditPayload = {
      tenantId: input.variance.tenantId,
      varianceId: input.variance.id,
      actor: input.actorId ?? 'system:reconciliation-agent',
      action: 'VARIANCE_RESOLVED',
      detail: `Variance ${input.variance.id} resolved as ${input.resolution}. Recovered AED: ${resolvedAed}. Notes: ${input.notes ?? 'None'}`,
      timestamp: now.toISOString(),
    };

    return {
      resolvedVariance,
      auditPayload,
    };
  }
}
