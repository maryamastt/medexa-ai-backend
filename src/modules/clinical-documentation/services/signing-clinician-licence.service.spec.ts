import { ForbiddenException } from '@nestjs/common';
import { SigningClinicianLicenceService } from './signing-clinician-licence.service';

describe('SigningClinicianLicenceService (WP-171)', () => {
  const tenantId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const signerId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
  const otherSignerId = '11111111-1111-4111-8111-111111111111';

  function createService(appUser: Record<string, unknown> | null) {
    const prisma = {
      appUser: {
        findFirst: async ({ where }: { where: { id: string } }) =>
          where.id === appUser?.id ? appUser : null,
      },
    };
    return new SigningClinicianLicenceService(prisma as never);
  }

  it('captures the authenticated signer authoritative DHA licence', async () => {
    const service = createService({
      id: signerId,
      dhaLicenceId: 'DHA-P-1234567',
    });
    await expect(
      service.resolveForSigning(tenantId, signerId, 'DHA-P-1234567'),
    ).resolves.toBe('DHA-P-1234567');
  });

  it('fails when signer licence is missing', async () => {
    const service = createService({ id: signerId, dhaLicenceId: null });
    await expect(service.resolveForSigning(tenantId, signerId, 'DHA-P-1234567')).rejects.toThrow(
      /missing or invalid/i,
    );
  });

  it('fails when signer licence is invalid', async () => {
    const service = createService({ id: signerId, dhaLicenceId: 'BAD-LICENCE' });
    await expect(service.resolveForSigning(tenantId, signerId, 'DHA-P-1234567')).rejects.toThrow(
      /missing or invalid/i,
    );
  });

  it('rejects another clinician encounter licence', async () => {
    const service = createService({
      id: signerId,
      dhaLicenceId: 'DHA-P-1234567',
    });
    await expect(
      service.resolveForSigning(tenantId, signerId, 'DHA-P-9999999'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('does not allow using another user licence record', async () => {
    const service = createService({
      id: otherSignerId,
      dhaLicenceId: 'DHA-P-8888888',
    });
    await expect(
      service.resolveForSigning(tenantId, otherSignerId, 'DHA-P-1234567'),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
