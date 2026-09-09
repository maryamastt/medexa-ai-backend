import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { RemittanceAdjustmentExpectationEntity } from '../entities/reconciliation.types';
import {
  AdjustmentExpectationKind,
  AdjustmentExpectationStatus,
} from '../enums';

export interface CreateExpectationInput {
  tenantId: string;
  claimId: string;
  activityId: string;
  serviceLineId?: string | null;
  expectedAed: number;
  originRemittanceId: string;
  reconciliationId: string;
  varianceId?: string | null;
  overpaymentCaseId?: string | null;
  kind?: AdjustmentExpectationKind;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

@Injectable()
export class RemittanceAdjustmentLedgerService {
  // ponytail: process-local; same pattern as ReconciliationService Maps
  private readonly expectations = new Map<string, RemittanceAdjustmentExpectationEntity>();

  createExpectation(input: CreateExpectationInput): RemittanceAdjustmentExpectationEntity {
    const expected = round2(input.expectedAed);
    const entry: RemittanceAdjustmentExpectationEntity = {
      id: randomUUID(),
      tenantId: input.tenantId,
      claimId: input.claimId,
      activityId: String(input.activityId).trim(),
      serviceLineId: input.serviceLineId ?? null,
      kind: input.kind ?? AdjustmentExpectationKind.UNPAID_RECOVERY,
      expectedAed: expected,
      remainingAed: expected,
      recoveredAed: 0,
      status: AdjustmentExpectationStatus.OPEN,
      originRemittanceId: input.originRemittanceId,
      reconciliationId: input.reconciliationId,
      varianceId: input.varianceId ?? null,
      overpaymentCaseId: input.overpaymentCaseId ?? null,
      appliedRemittanceIds: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    this.expectations.set(entry.id, entry);
    return entry;
  }

  listOpenForClaim(tenantId: string, claimId: string): RemittanceAdjustmentExpectationEntity[] {
    return Array.from(this.expectations.values()).filter(
      (e) =>
        e.tenantId === tenantId &&
        e.claimId === claimId &&
        (e.status === AdjustmentExpectationStatus.OPEN ||
          e.status === AdjustmentExpectationStatus.PARTIAL),
    );
  }

  findById(id: string): RemittanceAdjustmentExpectationEntity | undefined {
    return this.expectations.get(id);
  }

  listForClaim(tenantId: string, claimId: string): RemittanceAdjustmentExpectationEntity[] {
    return Array.from(this.expectations.values()).filter(
      (e) => e.tenantId === tenantId && e.claimId === claimId,
    );
  }

  /** Idempotent apply of a remittance payment against an open expectation. */
  applyPayment(
    expectationId: string,
    remittanceId: string,
    paymentAed: number,
  ): {
    entry: RemittanceAdjustmentExpectationEntity;
    match: 'exact' | 'partial' | 'over';
  } | null {
    const entry = this.expectations.get(expectationId);
    if (!entry) return null;
    if (entry.appliedRemittanceIds.includes(remittanceId)) return null;

    const amount = round2(Math.abs(paymentAed));
    if (amount <= 0) return null;

    const remaining = round2(entry.remainingAed);
    let match: 'exact' | 'partial' | 'over';
    if (amount === remaining) match = 'exact';
    else if (amount < remaining) match = 'partial';
    else match = 'over';

    const applied = match === 'over' ? remaining : amount;
    entry.recoveredAed = round2(entry.recoveredAed + applied);
    entry.remainingAed = round2(Math.max(0, entry.expectedAed - entry.recoveredAed));
    entry.status =
      entry.remainingAed <= 0
        ? AdjustmentExpectationStatus.CLOSED
        : AdjustmentExpectationStatus.PARTIAL;
    if (!entry.appliedRemittanceIds.includes(remittanceId)) {
      entry.appliedRemittanceIds.push(remittanceId);
    }
    entry.updatedAt = new Date();
    this.expectations.set(entry.id, entry);
    return { entry, match };
  }

  /** Test/support: reset ledger. */
  clearAll(): void {
    this.expectations.clear();
  }
}
