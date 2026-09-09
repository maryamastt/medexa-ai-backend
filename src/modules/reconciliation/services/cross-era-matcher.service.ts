import { Injectable } from '@nestjs/common';
import { RemitLineEntity } from '../entities/reconciliation.types';
import {
  AdjustmentExpectationKind,
  AdjustmentMatchResult,
} from '../enums';
import {
  RemittanceAdjustmentLedgerService,
} from './remittance-adjustment-ledger.service';

export interface CrossEraMatchProposal {
  remittanceId: string;
  remitLineId: string;
  expectationId: string;
  claimId: string;
  activityId: string;
  paymentAed: number;
  matchResult: AdjustmentMatchResult;
  serviceLineId?: string | null;
}

export type CrossEraMatchApplication = CrossEraMatchProposal;

export interface CrossEraMatchRunResult {
  lines: RemitLineEntity[];
  applications: CrossEraMatchApplication[];
}

export interface CrossEraProposeResult {
  lines: RemitLineEntity[];
  proposals: CrossEraMatchProposal[];
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

const RECOUPMENT_REASONS = new Set([
  'recoupment',
  'offset',
  'overpayment_recovery',
  'provider adjustment',
]);

@Injectable()
export class CrossEraMatcherService {
  constructor(private readonly ledger: RemittanceAdjustmentLedgerService) {}

  /**
   * Links supplemental reimbursements or recoupment deductions on a new ERA
   * to open adjustment expectations for the same claim.
   */
  applyOnIngest(input: {
    tenantId: string;
    claimId: string;
    remittanceId: string;
    transactionReference?: string | null;
    lines: RemitLineEntity[];
    billedActivityIds: Set<string>;
  }): CrossEraMatchRunResult {
    const proposed = this.proposeOnIngest(input);
    return this.applyProposals(input.claimId, input.remittanceId, proposed.lines, proposed.proposals);
  }

  /** Dry-run: identify cross-ERA links without mutating the ledger. */
  proposeOnIngest(input: {
    tenantId: string;
    claimId: string;
    remittanceId: string;
    lines: RemitLineEntity[];
    billedActivityIds: Set<string>;
  }): CrossEraProposeResult {
    const open = this.ledger.listOpenForClaim(input.tenantId, input.claimId);
    if (open.length === 0) {
      return { lines: input.lines, proposals: [] };
    }

    const proposals: CrossEraMatchProposal[] = [];
    const lines = input.lines.map((line) => ({ ...line }));

    for (const line of lines) {
      const payment = round2(line.paymentAmountAed);
      const activityId = String(line.activityId ?? '').trim();
      const reason = String(line.adjustmentReason ?? '').toLowerCase();

      if (payment < 0 || RECOUPMENT_REASONS.has(reason)) {
        const deduction = this.proposeDeduction(
          open,
          input.claimId,
          input.remittanceId,
          payment,
          activityId,
        );
        if (deduction) proposals.push(deduction);
        continue;
      }

      if (payment <= 0) continue;

      const onBilledActivity = activityId && input.billedActivityIds.has(activityId);
      if (onBilledActivity) continue;

      const candidate = this.pickRecoveryExpectation(open, activityId, payment);
      if (!candidate) continue;

      const matchResult = this.previewMatch(candidate, payment);
      if (!matchResult) continue;

      proposals.push({
        remittanceId: input.remittanceId,
        remitLineId: line.id,
        expectationId: candidate.id,
        claimId: input.claimId,
        activityId: candidate.activityId,
        paymentAed: payment,
        matchResult,
        serviceLineId: candidate.serviceLineId,
      });
    }

    return { lines, proposals };
  }

  applyProposals(
    claimId: string,
    remittanceId: string,
    lines: RemitLineEntity[],
    proposals: CrossEraMatchProposal[],
  ): CrossEraMatchRunResult {
    const applications: CrossEraMatchApplication[] = [];
    const updatedLines = lines.map((line) => ({ ...line }));

    for (const proposal of proposals) {
      if (proposal.matchResult === AdjustmentMatchResult.DEDUCTION) {
        const applied = this.ledger.applyPayment(
          proposal.expectationId,
          remittanceId,
          proposal.paymentAed,
        );
        if (!applied) continue;
        applications.push(proposal);
        continue;
      }

      const line = updatedLines.find((l) => l.id === proposal.remitLineId);
      if (!line) continue;

      const applied = this.ledger.applyPayment(
        proposal.expectationId,
        remittanceId,
        proposal.paymentAed,
      );
      if (!applied) continue;

      applications.push(proposal);
      line.crossEraMatched = true;
      line.adjustmentReason = line.adjustmentReason ?? 'supplemental_recovery';
      if (proposal.serviceLineId) {
        line.serviceLineId = proposal.serviceLineId;
        line.activityId = proposal.activityId;
      }
    }

    return { lines: updatedLines, applications };
  }

  private previewMatch(
    candidate: ReturnType<RemittanceAdjustmentLedgerService['listOpenForClaim']>[number],
    paymentAed: number,
  ): AdjustmentMatchResult | null {
    const remaining = round2(candidate.remainingAed);
    const amount = round2(Math.abs(paymentAed));
    if (amount <= 0) return null;
    if (amount === remaining) return AdjustmentMatchResult.EXACT;
    if (amount < remaining) return AdjustmentMatchResult.PARTIAL;
    return AdjustmentMatchResult.OVER;
  }

  private pickRecoveryExpectation(
    open: ReturnType<RemittanceAdjustmentLedgerService['listOpenForClaim']>,
    activityId: string,
    paymentAed: number,
  ) {
    const unpaid = open.filter((e) => e.kind === AdjustmentExpectationKind.UNPAID_RECOVERY);
    if (activityId) {
      const byActivity = unpaid.find((e) => e.activityId === activityId);
      if (byActivity) return byActivity;
    }
    if (unpaid.length === 1 && paymentAed <= unpaid[0].remainingAed + 0.01) {
      return unpaid[0];
    }
    return unpaid.find((e) => round2(e.remainingAed) === round2(paymentAed)) ?? null;
  }

  private proposeDeduction(
    open: ReturnType<RemittanceAdjustmentLedgerService['listOpenForClaim']>,
    claimId: string,
    remittanceId: string,
    paymentAed: number,
    activityId: string,
  ): CrossEraMatchProposal | null {
    const overpay = open.filter((e) => e.kind === AdjustmentExpectationKind.OVERPAYMENT_RETURN);
    const target =
      (activityId ? overpay.find((e) => e.activityId === activityId) : null) ??
      overpay[0];
    if (!target) return null;

    return {
      remittanceId,
      remitLineId: '',
      expectationId: target.id,
      claimId,
      activityId: target.activityId,
      paymentAed,
      matchResult: AdjustmentMatchResult.DEDUCTION,
      serviceLineId: target.serviceLineId,
    };
  }
}
