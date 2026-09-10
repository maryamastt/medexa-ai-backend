import { Test, TestingModule } from '@nestjs/testing';
import { RecoveryService } from './recovery.service';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { RecoveryAction } from '../dto/respond-recovery.dto';

describe('RecoveryService (WP-94 & WP-96)', () => {
  let service: RecoveryService;
  let prisma: {
    recoveryCase: {
      create: jest.Mock;
      findFirst: jest.Mock;
      findMany: jest.Mock;
      update: jest.Mock;
    };
    hicalReport: {
      create: jest.Mock;
      findFirst: jest.Mock;
      update: jest.Mock;
    };
    denialCase: {
      findFirst: jest.Mock;
      update: jest.Mock;
    };
  };

  const TENANT_ID = '00000000-0000-0000-0000-000000000001';

  beforeEach(async () => {
    prisma = {
      recoveryCase: {
        create: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        update: jest.fn(),
      },
      hicalReport: {
        create: jest.fn(),
        findFirst: jest.fn(),
        update: jest.fn(),
      },
      denialCase: {
        findFirst: jest.fn(),
        update: jest.fn(),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        RecoveryService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();

    service = module.get<RecoveryService>(RecoveryService);
  });

  it('should create a recovery case (WP-96)', async () => {
    prisma.recoveryCase.create.mockResolvedValue({
      id: 'rcv-1',
      tenantId: TENANT_ID,
      reason: 'On-site audit',
      amountAed: '5000.00',
      status: 'FLAGGED',
      fwaFlag: false,
    });

    const result = await service.createRecoveryCase(TENANT_ID, {
      reason: 'On-site audit',
      amountAed: 5000.0,
    });

    expect(result.id).toBe('rcv-1');
    expect(prisma.recoveryCase.create).toHaveBeenCalled();
  });

  it('should auto-trigger HICAL report when FWA flag is true (WP-94 / WP-96)', async () => {
    prisma.recoveryCase.create.mockResolvedValue({
      id: 'rcv-2',
      tenantId: TENANT_ID,
      reason: 'Fraud',
      fwaFlag: true,
      hicalRequired: true,
    });
    prisma.recoveryCase.findFirst.mockResolvedValue({ id: 'rcv-2', tenantId: TENANT_ID });
    prisma.hicalReport.create.mockResolvedValue({
      id: 'hcl-1',
      reportRef: 'HCL-20260910-1234',
      status: 'DRAFT',
    });

    const result = await service.createRecoveryCase(TENANT_ID, {
      reason: 'Fraud',
      amountAed: 15000.0,
      fwaFlag: true,
    });

    expect(result.fwaFlag).toBe(true);
    expect(prisma.hicalReport.create).toHaveBeenCalled();
  });

  it('should respond to a recovery demand (WP-96)', async () => {
    prisma.recoveryCase.findFirst.mockResolvedValue({
      id: 'rcv-1',
      tenantId: TENANT_ID,
      status: 'FLAGGED',
    });
    prisma.recoveryCase.update.mockResolvedValue({
      id: 'rcv-1',
      status: 'DISPUTED',
    });

    const result = await service.respondToRecovery(TENANT_ID, 'rcv-1', {
      action: RecoveryAction.CONTEST,
      responseNotes: 'Clawback demand is unjustified',
    });

    expect(result.status).toBe('DISPUTED');
    expect(prisma.recoveryCase.update).toHaveBeenCalledWith({
      where: { id: 'rcv-1' },
      data: expect.objectContaining({ status: 'DISPUTED' }),
    });
  });

  it('should file a HICAL report with DHIC (WP-94)', async () => {
    prisma.hicalReport.findFirst.mockResolvedValue({
      id: 'hcl-1',
      tenantId: TENANT_ID,
      reportRef: 'HCL-20260910-1234',
      denialCaseId: 'den-1',
      status: 'DRAFT',
    });
    prisma.hicalReport.update.mockResolvedValue({
      id: 'hcl-1',
      status: 'FILED',
    });
    prisma.denialCase.update.mockResolvedValue({});

    const result = await service.fileHicalReport(TENANT_ID, 'hcl-1');
    expect(result.status).toBe('FILED');
    expect(prisma.hicalReport.update).toHaveBeenCalledWith({
      where: { id: 'hcl-1' },
      data: expect.objectContaining({ status: 'FILED' }),
    });
    expect(prisma.denialCase.update).toHaveBeenCalledWith({
      where: { id: 'den-1' },
      data: expect.objectContaining({ hicalReference: 'HCL-20260910-1234' }),
    });
  });
});
