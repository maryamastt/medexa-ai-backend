import { Injectable } from '@nestjs/common';
import { PlbAdjustmentEntity } from '../entities/reconciliation.types';
import { AdjustmentExpectationKind, AdjustmentMatchResult } from '../enums';
import { RemittanceAdjustmentLedgerService } from './remittance-adjustment-ledger.service';
import { CrossEraMatchApplication } from './cross-era-matcher.service';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

@Injectable()
export class PlbAllocationService {
  constructor(private readonly ledger: RemittanceAdjustmentLedgerService) {}

  /**
   * Allocates provider-level envelope credits to open UNPAID_RECOVERY ledger entries.
   */
  allocate(input: {
    tenantId: string;
    claimId: string;
    remittanceId: string;
    plbAdjustments: PlbAdjustmentEntity[];
  }): CrossEraMatchApplication[] {
    const applications: CrossEraMatchApplication[] = [];
    for (const plb of input.plbAdjustments) {
      const credit = round2(plb.amountAed);
      if (credit <= 0) continue;

      const targetClaim = (plb.claimRef ?? input.claimId).trim();
      const open = this.ledger
        .listOpenForClaim(input.tenantId, targetClaim)
        .filter((e) => e.kind === AdjustmentExpectationKind.UNPAID_RECOVERY);
      if (open.length === 0) continue;

      const target =
        open.find((e) => round2(e.remainingAed) === credit) ??
        open.sort((a, b) => b.remainingAed - a.remainingAed)[0];

      const applied = this.ledger.applyPayment(target.id, input.remittanceId, credit);
      if (!applied) continue;

      applications.push({
        expectationId: target.id,
        remitLineId: '',
        claimId: targetClaim,
        activityId: target.activityId,
        paymentAed: credit,
        matchResult:
          applied.match === 'exact'
            ? AdjustmentMatchResult.EXACT
            : applied.match === 'partial'
              ? AdjustmentMatchResult.PARTIAL
              : AdjustmentMatchResult.OVER,
        serviceLineId: target.serviceLineId,
        remittanceId: input.remittanceId,
      });
    }
    return applications;
  }
}
