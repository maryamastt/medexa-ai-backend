import { ReversalNettingService } from './reversal-netting.service';
import { RemitLineEntity } from '../entities/reconciliation.types';
import { RemitLineStatus } from '../enums';

describe('ReversalNettingService', () => {
  const svc = new ReversalNettingService();

  it('nets reversal and replacement on the same activityId', () => {
    const lines: RemitLineEntity[] = [
      {
        id: 'l1',
        tenantId: 't',
        remittanceId: 'r',
        activityId: 'A1',
        code: '99213',
        netAed: 100,
        paymentAmountAed: -100,
        varianceAed: 200,
        status: RemitLineStatus.UNMATCHED,
        createdAt: new Date(),
      },
      {
        id: 'l2',
        tenantId: 't',
        remittanceId: 'r',
        activityId: 'A1',
        code: '99213',
        netAed: 100,
        paymentAmountAed: 150,
        varianceAed: -50,
        status: RemitLineStatus.UNMATCHED,
        createdAt: new Date(),
      },
    ];
    const out = svc.netReversalReplacementLines(lines);
    expect(out).toHaveLength(1);
    expect(out[0].paymentAmountAed).toBe(50);
  });
});
