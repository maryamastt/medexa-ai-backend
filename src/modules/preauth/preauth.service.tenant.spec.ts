import { runWithTenant } from '../../common/tenancy/tenant-context';
import { PreauthService } from './preauth.service';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';

function buildListQueueService() {
  const serviceOrderFindMany = jest.fn();
  const prisma = {
    enabled: true,
    db: { serviceOrder: { findMany: serviceOrderFindMany } },
    raw: {
      serviceOrder: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'leaked-order',
            tenantId: TENANT_B,
            code: '99999',
            description: 'Leaked',
            authRequirement: 'Required',
            releaseState: 'Blocked',
            updatedAt: new Date(),
            authorizationRequest: null,
            visit: null,
          },
        ]),
      },
    },
    runWithTenant: jest.fn(
      async (_scope: { tenantId: string }, fn: () => Promise<unknown>) => fn(),
    ),
  };

  /*
    Positional construction: this suite exercises `listQueue` only, so every
    collaborator except Prisma is a placeholder. The count must track
    `PreauthService`'s constructor — a missing placeholder silently shifts
    `prisma` into another slot and the service reports "Database is not
    configured" rather than the leak this test exists to catch.
  */
  const service = new PreauthService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    prisma as never,
  );

  return { service, prisma, serviceOrderFindMany };
}

describe('PreauthService.listQueue — tenant-scoped db client', () => {
  it('queries through prisma.db, not prisma.raw', async () => {
    const { service, prisma, serviceOrderFindMany } = buildListQueueService();
    serviceOrderFindMany.mockResolvedValue([]);

    await runWithTenant(TENANT_A, () =>
      service.listQueue(TENANT_A, { includeNeedsAssess: true }),
    );

    expect(serviceOrderFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tenantId: TENANT_A }),
      }),
    );
    expect(prisma.raw.serviceOrder.findMany).not.toHaveBeenCalled();
  });
});
