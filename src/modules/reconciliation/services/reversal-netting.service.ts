import { Injectable } from '@nestjs/common';
import { RemitLineEntity } from '../entities/reconciliation.types';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Nets reversal + replacement rows sharing the same activityId on one remittance
 * before line classification (take-back then re-issue on same ERA).
 */
@Injectable()
export class ReversalNettingService {
  netReversalReplacementLines(lines: RemitLineEntity[]): RemitLineEntity[] {
    const byActivity = new Map<string, RemitLineEntity[]>();
    const noActivity: RemitLineEntity[] = [];

    for (const line of lines) {
      const key = String(line.activityId ?? '').trim();
      if (!key) {
        noActivity.push(line);
        continue;
      }
      const group = byActivity.get(key) ?? [];
      group.push(line);
      byActivity.set(key, group);
    }

    const merged: RemitLineEntity[] = [...noActivity];

    for (const [, group] of byActivity) {
      if (group.length === 1) {
        merged.push(group[0]);
        continue;
      }
      const hasNegative = group.some((l) => l.paymentAmountAed < 0);
      const hasPositive = group.some((l) => l.paymentAmountAed > 0);
      if (!hasNegative || !hasPositive) {
        merged.push(...group);
        continue;
      }
      const anchor = group[group.length - 1];
      const netPayment = round2(group.reduce((s, l) => s + l.paymentAmountAed, 0));
      const netBilled = round2(group.reduce((s, l) => s + l.netAed, 0));
      merged.push({
        ...anchor,
        netAed: netBilled,
        paymentAmountAed: netPayment,
        varianceAed: round2(netBilled - netPayment),
        adjustmentReason: anchor.adjustmentReason ?? 'reversal_replacement_net',
      });
    }

    return merged;
  }
}
