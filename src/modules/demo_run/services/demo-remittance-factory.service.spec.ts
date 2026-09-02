import { DemoRemittanceFactoryService } from './demo-remittance-factory.service';

describe('DemoRemittanceFactoryService', () => {
  const prisma = {
    case: { findFirst: jest.fn() },
  };
  const factory = new DemoRemittanceFactoryService(prisma as never);

  it('maps payRatio to line payment amounts', async () => {
    prisma.case.findFirst.mockResolvedValue({
      caseRef: 'DEMO-1',
      payer: { payerCode: 'NEXTCARE' },
      serviceLines: [
        { activityId: 'ACT-1', code: '99213', netAed: { toString: () => '350' } },
      ],
      claimSubmissions: [{ claimId: 'CLM-DEMO-1' }],
    });

    const dto = await factory.buildFromClaim('case-id', 'tenant-id', { payRatio: 0.85 });
    expect(dto.lines[0].netAed).toBe(350);
    expect(dto.lines[0].paymentAmountAed).toBe(297.5);
    expect(dto.claimRef).toBe('CLM-DEMO-1');
  });

  it('sets denial code when payRatio is zero', async () => {
    prisma.case.findFirst.mockResolvedValue({
      caseRef: 'DEMO-3',
      payer: { payerCode: 'NEXTCARE' },
      serviceLines: [
        { activityId: 'ACT-1', code: '99213', netAed: { toString: () => '350' } },
      ],
      claimSubmissions: [],
    });

    const dto = await factory.buildFromClaim('case-id', 'tenant-id', {
      payRatio: 0,
      denialCode: 'PRCE-002',
    });
    expect(dto.lines[0].paymentAmountAed).toBe(0);
    expect(dto.lines[0].denialCode).toBe('PRCE-002');
  });
});
