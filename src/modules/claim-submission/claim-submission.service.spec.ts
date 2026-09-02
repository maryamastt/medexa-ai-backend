import { QueryStatus } from '@prisma/client';
import { ClaimSubmissionService } from './claim-submission.service';
import { ClaimAssemblyBlockedException } from './exceptions/claim-assembly-blocked.exception';
import type { CaseAssemblyContext } from './services/assembly-gates';

function baseCase(
  documentationQueries: CaseAssemblyContext['documentationQueries'] = [],
): CaseAssemblyContext {
  return {
    id: 'case-1',
    tenantId: 'tenant-1',
    caseRef: 'CASE-1',
    payerId: 'payer-1',
    coverageId: null,
    visitId: 'visit-1',
    patientId: 'patient-1',
    encounterId: null,
    status: 'Approved' as CaseAssemblyContext['status'],
    submissionStatus: 'NotReady' as CaseAssemblyContext['submissionStatus'],
    createdAt: new Date(),
    updatedAt: new Date(),
    deletedAt: null,
    createdBy: '',
    updatedBy: '',
    payer: {
      id: 'payer-1',
      payerCode: 'PAY-1',
      name: 'Payer',
      type: 'INSURANCE',
      license: null,
      active: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    },
    coverage: null,
    visit: null,
    diagnoses: [],
    serviceLines: [],
    documentationQueries,
    eligibilityReference: '',
  } as CaseAssemblyContext;
}

describe('ClaimSubmissionService.runScrub (WP-175)', () => {
  const assembly = {
    latestSubmission: jest.fn(),
    assembleClaimSubmission: jest.fn(),
    loadCaseContext: jest.fn(),
  };
  const scrub = {
    runScrub: jest.fn(),
  };
  const service = new ClaimSubmissionService(
    assembly as never,
    scrub as never,
    {} as never,
    {} as never,
    {} as never,
  );

  beforeEach(() => {
    jest.resetAllMocks();
    assembly.latestSubmission.mockResolvedValue({ id: 'submission-1' });
    assembly.assembleClaimSubmission.mockResolvedValue({ id: 'submission-1' });
    scrub.runScrub.mockResolvedValue({ id: 'submission-1', blockers: [] });
  });

  it('blocks OPEN documentation query before scrub runs', async () => {
    assembly.loadCaseContext.mockResolvedValue(
      baseCase([
        {
          id: 'q-open',
          tenantId: 'tenant-1',
          caseId: 'case-1',
          reason: 'MissingMDM',
          status: QueryStatus.Open,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]),
    );

    await expect(service.runScrub('case-1', 'reviewer', 'tenant-1')).rejects.toBeInstanceOf(
      ClaimAssemblyBlockedException,
    );
    expect(scrub.runScrub).not.toHaveBeenCalled();
  });

  it('blocks ANSWERED documentation query before scrub runs', async () => {
    assembly.loadCaseContext.mockResolvedValue(
      baseCase([
        {
          id: 'q-answered',
          tenantId: 'tenant-1',
          caseId: 'case-1',
          reason: 'MissingMDM',
          status: QueryStatus.Answered,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]),
    );

    await expect(service.runScrub('case-1', 'reviewer', 'tenant-1')).rejects.toBeInstanceOf(
      ClaimAssemblyBlockedException,
    );
    expect(scrub.runScrub).not.toHaveBeenCalled();
  });

  it('allows scrub when documentation query is CLOSED', async () => {
    assembly.loadCaseContext.mockResolvedValue(
      baseCase([
        {
          id: 'q-closed',
          tenantId: 'tenant-1',
          caseId: 'case-1',
          reason: 'MissingMDM',
          status: QueryStatus.Closed,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]),
    );

    await service.runScrub('case-1', 'reviewer', 'tenant-1');
    expect(scrub.runScrub).toHaveBeenCalledWith('submission-1', 'reviewer');
  });

  it('blocks when any non-CLOSED query remains among multiple queries', async () => {
    assembly.loadCaseContext.mockResolvedValue(
      baseCase([
        {
          id: 'q-closed',
          tenantId: 'tenant-1',
          caseId: 'case-1',
          reason: 'Other',
          status: QueryStatus.Closed,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
        {
          id: 'q-open',
          tenantId: 'tenant-1',
          caseId: 'case-1',
          reason: 'MissingMDM',
          status: QueryStatus.Open,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]),
    );

    await expect(service.runScrub('case-1', 'reviewer', 'tenant-1')).rejects.toBeInstanceOf(
      ClaimAssemblyBlockedException,
    );
    expect(scrub.runScrub).not.toHaveBeenCalled();
  });
});
