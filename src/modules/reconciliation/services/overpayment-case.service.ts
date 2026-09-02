import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { OverpaymentCaseEntity, RemitLineEntity } from '../entities/reconciliation.types';
import { OverpaymentCaseStatus, RemitLineStatus } from '../enums';
import { RemittanceAdjustmentLedgerService } from './remittance-adjustment-ledger.service';
import { AdjustmentExpectationKind } from '../enums';

export interface DetectOverpaymentInput {
  tenantId: string;
  claimId: string;
  reconciliationId: string;
  remittanceId: string;
  lines: RemitLineEntity[];
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

@Injectable()
export class OverpaymentCaseService {
  private readonly logger = new Logger(OverpaymentCaseService.name);
  private readonly cases = new Map<string, OverpaymentCaseEntity>();

  constructor(private readonly ledger: RemittanceAdjustmentLedgerService) {}

  detectAndOpenCases(input: DetectOverpaymentInput): OverpaymentCaseEntity[] {
    const opened: OverpaymentCaseEntity[] = [];
    for (const line of input.lines) {
      if (!line.serviceLineId) continue;
      if (line.status === RemitLineStatus.UNMATCHED) continue;
      const contracted = round2(line.netAed);
      const paid = round2(line.paymentAmountAed);
      if (contracted <= 0 || paid <= contracted) continue;

      const duplicate = this.listForClaim(input.tenantId, input.claimId).find(
        (c) =>
          c.activityId === String(line.activityId).trim() &&
          c.status === OverpaymentCaseStatus.OPEN,
      );
      if (duplicate) continue;

      const overpaymentAed = round2(paid - contracted);
      const caseId = randomUUID();
      const expectation = this.ledger.createExpectation({
        tenantId: input.tenantId,
        claimId: input.claimId,
        activityId: line.activityId,
        serviceLineId: line.serviceLineId,
        expectedAed: overpaymentAed,
        originRemittanceId: input.remittanceId,
        reconciliationId: input.reconciliationId,
        kind: AdjustmentExpectationKind.OVERPAYMENT_RETURN,
        overpaymentCaseId: caseId,
      });

      const now = new Date();
      const opCase: OverpaymentCaseEntity = {
        id: caseId,
        tenantId: input.tenantId,
        claimId: input.claimId,
        activityId: String(line.activityId).trim(),
        serviceLineId: line.serviceLineId,
        contractedAed: contracted,
        paidAed: paid,
        overpaymentAed,
        status: OverpaymentCaseStatus.OPEN,
        originRemittanceId: input.remittanceId,
        reconciliationId: input.reconciliationId,
        ledgerExpectationId: expectation.id,
        recoveredAed: 0,
        createdAt: now,
        updatedAt: now,
      };
      this.cases.set(opCase.id, opCase);
      opened.push(opCase);
      this.logger.log(
        `Overpayment detected claim=${input.claimId} activity=${line.activityId} amount=${overpaymentAed}`,
      );
    }
    return opened;
  }

  closeOnRecoupment(
    expectationId: string,
    recoveredAed: number,
    method: 'offset' | 'refund' = 'offset',
  ): OverpaymentCaseEntity | null {
    const opCase = Array.from(this.cases.values()).find(
      (c) => c.ledgerExpectationId === expectationId,
    );
    if (!opCase) return null;
    opCase.recoveredAed = round2(opCase.recoveredAed + Math.abs(recoveredAed));
    opCase.updatedAt = new Date();
    if (opCase.recoveredAed >= opCase.overpaymentAed - 0.01) {
      opCase.status =
        method === 'refund'
          ? OverpaymentCaseStatus.REFUND_CONFIRMED
          : OverpaymentCaseStatus.OFFSET_MATCHED;
    }
    this.cases.set(opCase.id, opCase);
    return opCase;
  }

  listForClaim(tenantId: string, claimId: string): OverpaymentCaseEntity[] {
    return Array.from(this.cases.values()).filter(
      (c) => c.tenantId === tenantId && c.claimId === claimId,
    );
  }

  findById(id: string): OverpaymentCaseEntity | undefined {
    return this.cases.get(id);
  }

  clearAll(): void {
    this.cases.clear();
  }
}
