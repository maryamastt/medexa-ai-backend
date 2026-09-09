import { NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { DocumentAttachService } from './document-attach.service';

const TENANT = 'ten-1';
const ORDER = 'order-1';

function buildPrisma(overrides: {
  auth?: unknown;
  doc?: unknown;
  missingCount?: number;
}) {
  const update = jest.fn().mockResolvedValue({});
  return {
    prisma: {
      enabled: true,
      db: {
        authorizationRequest: {
          findFirst: jest.fn().mockResolvedValue(
            overrides.auth === undefined
              ? {
                  id: 'auth-1',
                  documentRequirements: [
                    { id: 'req-1', label: 'Prior ultrasound report', state: 'Missing' },
                    { id: 'req-2', label: 'Referral letter', state: 'Missing' },
                  ],
                }
              : overrides.auth,
          ),
        },
        supportingDoc: {
          findFirst: jest.fn().mockResolvedValue(
            overrides.doc === undefined
              ? { id: 'doc-1', state: 'PROVIDED' }
              : overrides.doc,
          ),
        },
        documentRequirement: {
          update,
          count: jest.fn().mockResolvedValue(overrides.missingCount ?? 1),
        },
      },
    },
    update,
  };
}

function serviceFor(overrides: Parameters<typeof buildPrisma>[0] = {}) {
  const { prisma, update } = buildPrisma(overrides);
  return { service: new DocumentAttachService(prisma as never), prisma, update };
}

const base = {
  tenantId: TENANT,
  serviceOrderId: ORDER,
  documentId: 'doc-1',
  actor: 'reviewer-1',
};

describe('DocumentAttachService — API Spec §5.6 documents', () => {
  it('links a document to the requirement it satisfies', async () => {
    const { service, update } = serviceFor({ missingCount: 1 });

    const result = await service.attach({
      ...base,
      satisfiesRequirement: 'Prior ultrasound report',
    });

    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'req-1' },
        data: expect.objectContaining({
          supportingDocId: 'doc-1',
          state: 'Provided',
        }),
      }),
    );
    expect(result.remainingMissing).toBe(1);
  });

  it('matches the requirement name case- and whitespace-insensitively', async () => {
    // The reviewer is copying a label out of a rendered list. Refusing it over a
    // trailing space is a validation error that teaches the client nothing.
    const { service, update } = serviceFor({});
    await service.attach({
      ...base,
      satisfiesRequirement: '  prior ULTRASOUND report ',
    });
    expect(update).toHaveBeenCalled();
  });

  it('refuses an unknown requirement rather than creating one', async () => {
    /*
      Inventing a requirement row here would let a caller mark a documentation
      gap closed that no rule ever opened — the readiness score would rise on
      evidence the rules never asked for.
    */
    const { service, update } = serviceFor({});
    await expect(
      service.attach({ ...base, satisfiesRequirement: 'Something nobody asked for' }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(update).not.toHaveBeenCalled();
  });

  it('refuses a document that has not finished scanning', async () => {
    /*
      §5.6: 422 DOMAIN_RULE_VIOLATION when the document is still PENDING_SCAN.
      Without this an unscanned upload could raise a request's readiness score
      and carry it into a payer submission.
    */
    const { service, update } = serviceFor({
      doc: { id: 'doc-1', state: 'PENDING_SCAN' },
    });
    await expect(
      service.attach({ ...base, satisfiesRequirement: 'Prior ultrasound report' }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
    expect(update).not.toHaveBeenCalled();
  });

  it('refuses a quarantined document', async () => {
    const { service } = serviceFor({ doc: { id: 'doc-1', state: 'QUARANTINED' } });
    await expect(
      service.attach({ ...base, satisfiesRequirement: 'Prior ultrasound report' }),
    ).rejects.toBeInstanceOf(UnprocessableEntityException);
  });

  it('404s when the order has no assessment yet', async () => {
    const { service } = serviceFor({ auth: null });
    await expect(
      service.attach({ ...base, satisfiesRequirement: 'Prior ultrasound report' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('404s when the document is not in the caller tenant', async () => {
    // The query is already tenant-narrowed; this asserts the miss is reported as
    // "not found" rather than proceeding with a null document.
    const { service } = serviceFor({ doc: null });
    await expect(
      service.attach({ ...base, satisfiesRequirement: 'Prior ultrasound report' }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
