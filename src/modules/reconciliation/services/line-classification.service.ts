import { Injectable } from '@nestjs/common';
import { RemitLineEntity } from '../entities/reconciliation.types';
import { RemitLineStatus } from '../enums';

export interface ClassifyLinesInput {
  lines: RemitLineEntity[];
  materialityToleranceAed?: number;
}

export interface ClassifyLinesResult {
  classifiedLines: RemitLineEntity[];
  matchedCount: number;
  underpaidCount: number;
  shortPaidCount: number;
  unmatchedCount: number;
}

/**
 * WP-81 Line Status Classification:
 * Evaluates line variance = (net_aed - payment_amount_aed) against materiality tolerance.
 * Statuses:
 *  - MATCHED: variance <= tolerance
 *  - UNDERPAID: variance > tolerance AND has denial code or adjustment reason
 *  - SHORT_PAID: variance > tolerance AND has NO stated reason
 *  - UNMATCHED: serviceLineId is null
 */
@Injectable()
export class LineClassificationService {
  classifyLines(input: ClassifyLinesInput): ClassifyLinesResult {
    const tolerance = input.materialityToleranceAed ?? 0.0;
    let matchedCount = 0;
    let underpaidCount = 0;
    let shortPaidCount = 0;
    let unmatchedCount = 0;

    const classifiedLines = input.lines.map((line) => {
      // 1. Unmatched line if no ServiceLine link
      if (!line.serviceLineId) {
        unmatchedCount++;
        return {
          ...line,
          status: RemitLineStatus.UNMATCHED,
        };
      }

      const variance = Math.round((line.netAed - line.paymentAmountAed) * 100) / 100;

      // 2. Fully matched within materiality tolerance
      if (variance <= tolerance) {
        matchedCount++;
        return {
          ...line,
          status: RemitLineStatus.MATCHED,
        };
      }

      // 3. Shortfall with stated reason / denial code -> Underpaid
      const hasDenial = Boolean(line.denialCodeId && line.denialCodeId.trim().length > 0);
      const hasReason = Boolean(line.adjustmentReason && line.adjustmentReason.trim().length > 0);

      if (hasDenial || hasReason) {
        underpaidCount++;
        return {
          ...line,
          status: RemitLineStatus.UNDERPAID,
        };
      }

      // 4. Shortfall with zero stated reason -> Short-paid
      shortPaidCount++;
      return {
        ...line,
        status: RemitLineStatus.SHORT_PAID,
      };
    });

    return {
      classifiedLines,
      matchedCount,
      underpaidCount,
      shortPaidCount,
      unmatchedCount,
    };
  }
}
