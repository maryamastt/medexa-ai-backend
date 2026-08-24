import { ClaimSubmissionStatus } from '@prisma/client';
import { ClaimPipelineService } from './claim-pipeline.service';
import { ClaimAssemblyBlockedException } from '../exceptions/claim-assembly-blocked.exception';
import { ClaimScrubBlockedException } from '../exceptions/claim-scrub-blocked.exception';

jest.mock('./claim-submission-xml.service', () => ({
  ...jest.requireActual('./claim-submission-xml.service'),
  renderClaimSubmissionXml: () =>
    '<?xml version="1.0" encoding="UTF-8"?><Claim.Submission></Claim.Submission>',
  submissionFieldsFromCase: () => ({
    claimId: 'CASE-1',
    payer: { payerCode: 'INS1' },
    tpa: null,
    grossAed: 150,
    patientShareAed: 0,
    netAed: 150,
    dispositionFlag: 'PRODUCTION',
  }),
  receiverIdForCase: () => 'INS1',
}));

describe('ClaimPipelineService (WP-75–78)', () => {
  const caseRow = {
    id: 'case-1',
    tenantId: 't1',
    tenant: { facilityLicense: 'DHA-F-1' },
    payer: { payerCode: 'INS1' },
    serviceLines: [{ netAed: { toString: () => '150' } }],
  };

  function setup(overrides?: {
    existing?: { status: ClaimSubmissionStatus; claimId: string } | null;
    passed?: boolean;
  }) {
    const prisma = {
      eclaimPayload: { create: jest.fn().mockResolvedValue({ id: 'pay-1' }) },
      claimSubmission: {
        update: jest.fn().mockImplementation(({ data }) => ({ id: 'sub-1', ...data })),
      },
      resubmission: { update: jest.fn(), create: jest.fn() },
      scrubFinding: { createMany: jest.fn() },
      case: { update: jest.fn() },
      auditEvent: { create: jest.fn() },
    };
    const assembly = {
      loadCaseContext: jest.fn().mockResolvedValue(caseRow),
      assertClaimSubmissionEligibility: jest.fn(),
      latestSubmission: jest.fn().mockResolvedValue(overrides?.existing ?? null),
      assembleClaimSubmission: jest.fn().mockResolvedValue({
        id: 'sub-1',
        claimId: 'CASE-1',
        status: ClaimSubmissionStatus.Scrubbing,
      }),
      buildCanonicalClaim: jest.fn(),
    };
    const scrub = {
      runScrub: jest.fn().mockResolvedValue({
        passed: overrides?.passed ?? true,
        blockers: [],
        warnings: [],
      }),
      ensureMockBrvrRules: jest.fn(),
    };
    const pipeline = new ClaimPipelineService(prisma as never, assembly as never, scrub as never);
    return { pipeline, prisma, assembly, scrub };
  }

  it('submitClaimSubmission transmits after a clean scrub (WP-75)', async () => {
    const { pipeline, prisma } = setup();
    const submitted = await pipeline.submitClaimSubmission('case-1', 'tester');
    expect(submitted.status).toBe(ClaimSubmissionStatus.Submitted);
    expect(prisma.eclaimPayload.create).toHaveBeenCalled();
    expect(prisma.case.update).toHaveBeenCalled();
  });

  it('refuses a second submit once status has left Scrubbing', async () => {
    const { pipeline } = setup({
      existing: { status: ClaimSubmissionStatus.Submitted, claimId: 'CASE-1' },
    });
    await expect(pipeline.submitClaimSubmission('case-1')).rejects.toBeInstanceOf(
      ClaimAssemblyBlockedException,
    );
  });

  it('raises ClaimScrubBlockedException when scrub fails', async () => {
    const { pipeline } = setup({ passed: false });
    await expect(pipeline.submitClaimSubmission('case-1')).rejects.toBeInstanceOf(
      ClaimScrubBlockedException,
    );
  });

  it('resubmit requires a comment', async () => {
    const { pipeline } = setup();
    await expect(
      pipeline.resubmitClaimSubmission('case-1', { resubmissionType: 'Correction' }),
    ).rejects.toBeInstanceOf(ClaimAssemblyBlockedException);
  });
});
