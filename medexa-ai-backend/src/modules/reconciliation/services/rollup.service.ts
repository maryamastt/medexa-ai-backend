import { Injectable } from '@nestjs/common';
import { ReconciliationEntity, RemitLineEntity } from '../entities/reconciliation.types';
import { ReconStatus, RemitLineStatus } from '../enums';

export interface RollupInput {
  reconciliation: ReconciliationEntity;
  lines: RemitLineEntity[];
}

export interface RollupResult {
  billedAed: number;
  paidAed: number;
  varianceAed: number;
  status: ReconStatus;
  lineStatuses: RemitLineStatus[];
}

/**
 * WP-82 Financial Rollup & Worst-Line Status Precedence:
 * Precedence hierarchy: UNMATCHED > SHORT_PAID > UNDERPAID > MATCHED
 */
@Injectable()
export class RollupService {
  private readonly STATUS_SEVERITY_ORDER: RemitLineStatus[] = [
    RemitLineStatus.UNMATCHED,
    RemitLineStatus.SHORT_PAID,
    RemitLineStatus.UNDERPAID,
    RemitLineStatus.MATCHED,
  ];

  calculateRollup(input: RollupInput): RollupResult {
    let billedAed = 0;
    let paidAed = 0;
    const lineStatuses: RemitLineStatus[] = [];

    for (const line of input.lines) {
      billedAed += line.netAed;
      paidAed += line.paymentAmountAed;
      lineStatuses.push(line.status);
    }

    billedAed = Math.round(billedAed * 100) / 100;
    paidAed = Math.round(paidAed * 100) / 100;
    const varianceAed = Math.round((billedAed - paidAed) * 100) / 100;

    const status = this.deriveWorstStatus(lineStatuses);

    return {
      billedAed,
      paidAed,
      varianceAed,
      status,
      lineStatuses,
    };
  }

  deriveWorstStatus(statuses: RemitLineStatus[]): ReconStatus {
    if (statuses.length === 0) {
      return ReconStatus.UNMATCHED;
    }

    for (const severity of this.STATUS_SEVERITY_ORDER) {
      if (statuses.includes(severity)) {
        switch (severity) {
          case RemitLineStatus.UNMATCHED:
            return ReconStatus.UNMATCHED;
          case RemitLineStatus.SHORT_PAID:
            return ReconStatus.SHORT_PAID;
          case RemitLineStatus.UNDERPAID:
            return ReconStatus.UNDERPAID;
          case RemitLineStatus.MATCHED:
            return ReconStatus.MATCHED;
        }
      }
    }

    return ReconStatus.UNMATCHED;
  }
}
