import { Test, TestingModule } from '@nestjs/testing';
import { ComplaintsService } from './complaints.service';
import { PrismaService } from '../../../infrastructure/database/prisma.service';

describe('ComplaintsService (WP-95)', () => {
  let service: ComplaintsService;
  let prisma: {
    complaintCase: {
      create: jest.Mock;
      findFirst: jest.Mock;
      findMany: jest.Mock;
      update: jest.Mock;
    };
  };

  const TENANT_ID = '00000000-0000-0000-0000-000000000001';

  beforeEach(async () => {
    prisma = {
      complaintCase: {
        create: jest.fn(),
        findFirst: jest.fn(),
        findMany: jest.fn(),
        update: jest.fn(),
      },
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ComplaintsService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();

    service = module.get<ComplaintsService>(ComplaintsService);
  });

  it('should log a new complaint (WP-95)', async () => {
    prisma.complaintCase.create.mockResolvedValue({
      id: 'cmp-1',
      tenantId: TENANT_ID,
      category: 'Denial of coverage',
      detail: 'Payer breach on auth obligation',
      status: 'LOGGED',
      intakeSource: 'MANUAL',
    });

    const result = await service.createComplaint(TENANT_ID, {
      category: 'Denial of coverage',
      detail: 'Payer breach on auth obligation',
    });

    expect(result.id).toBe('cmp-1');
    expect(prisma.complaintCase.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: TENANT_ID,
          category: 'Denial of coverage',
          status: 'LOGGED',
        }),
      }),
    );
  });

  it('should escalate complaint to formal DHIC grievance (WP-95)', async () => {
    prisma.complaintCase.findFirst.mockResolvedValue({
      id: 'cmp-1',
      tenantId: TENANT_ID,
      category: 'Denial of coverage',
      detail: 'Original complaint narrative',
      status: 'LOGGED',
    });

    prisma.complaintCase.update.mockResolvedValue({
      id: 'cmp-1',
      status: 'ESCALATED_TO_GRIEVANCE',
    });

    const result = await service.escalateToGrievance(TENANT_ID, 'cmp-1', {
      reason: 'Internal remedies exhausted',
    });

    expect(result.status).toBe('ESCALATED_TO_GRIEVANCE');
    expect(prisma.complaintCase.update).toHaveBeenCalledWith({
      where: { id: 'cmp-1' },
      data: expect.objectContaining({
        status: 'ESCALATED_TO_GRIEVANCE',
      }),
    });
  });

  it('should list tenant complaints', async () => {
    prisma.complaintCase.findMany.mockResolvedValue([
      { id: 'cmp-1', tenantId: TENANT_ID, category: 'Staff service' },
    ]);

    const list = await service.listComplaints(TENANT_ID);
    expect(list).toHaveLength(1);
    expect(prisma.complaintCase.findMany).toHaveBeenCalledWith({
      where: { tenantId: TENANT_ID, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  });
});
