import { Test, TestingModule } from '@nestjs/testing';
import { ClaimSubmissionController } from './claim-submission.controller';
import { ClaimSubmissionService } from './claim-submission.service';
import { TenancyService } from '../../common/tenancy/tenancy.service';
import { ClaimAssemblyBlockedException } from './exceptions/claim-assembly-blocked.exception';

describe('ClaimSubmissionController preview (WP-73)', () => {
  let controller: ClaimSubmissionController;
  const previewClaimSubmissionXml = jest.fn();

  beforeEach(async () => {
    previewClaimSubmissionXml.mockReset();
    const module: TestingModule = await Test.createTestingModule({
      controllers: [ClaimSubmissionController],
      providers: [
        {
          provide: ClaimSubmissionService,
          useValue: { previewClaimSubmissionXml },
        },
        {
          provide: TenancyService,
          useValue: { resolveTenantId: () => 'tenant-1' },
        },
      ],
    }).compile();

    controller = module.get(ClaimSubmissionController);
  });

  function mockRes() {
    const res = {
      json: jest.fn().mockReturnThis(),
      type: jest.fn().mockReturnThis(),
      send: jest.fn().mockReturnThis(),
    };
    return res;
  }

  it('defaults to application/xml', async () => {
    previewClaimSubmissionXml.mockResolvedValue({
      xml: '<?xml version="1.0"?><Claim.Submission></Claim.Submission>',
      submission: { dispositionFlag: 'PRODUCTION' },
      generatedAt: new Date('2026-08-24T08:00:00.000Z'),
    });
    const res = mockRes();
    await controller.getPreview('case-id', { headers: {} } as never, res as never);

    expect(res.type).toHaveBeenCalledWith('application/xml');
    expect(res.send).toHaveBeenCalledWith(expect.stringContaining('<Claim.Submission'));
  });

  it('returns JSON wrapper when Accept is application/json', async () => {
    previewClaimSubmissionXml.mockResolvedValue({
      xml: '<?xml version="1.0"?><Claim.Submission></Claim.Submission>',
      submission: { dispositionFlag: 'PRODUCTION' },
      generatedAt: new Date('2026-08-24T08:00:00.000Z'),
    });
    const res = mockRes();
    await controller.getPreview(
      'case-id',
      { headers: {} } as never,
      res as never,
      'application/json',
    );

    expect(res.json).toHaveBeenCalledWith({
      xml: expect.stringContaining('<Claim.Submission'),
      generatedAt: '2026-08-24T08:00:00.000Z',
      dispositionFlag: 'PRODUCTION',
    });
  });

  it('propagates assembly blockers as 422', async () => {
    previewClaimSubmissionXml.mockRejectedValue(
      new ClaimAssemblyBlockedException([
        'QUERY_OPEN: unresolved documentation query q-1 (reason) is still open.',
      ]),
    );
    const res = mockRes();
    await expect(
      controller.getPreview('case-id', { headers: {} } as never, res as never),
    ).rejects.toBeInstanceOf(ClaimAssemblyBlockedException);
  });
});
