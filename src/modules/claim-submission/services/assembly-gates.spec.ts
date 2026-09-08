import {
  DiagnosisType,
  EligibilityOutcome,
} from '@prisma/client';
import { CaseStatus, QueryStatus } from '../../../common/enums';
import {
  assertCaseApproved,
  collectUpstreamBlockers,
  openDocumentationQueryBlockers,
  assertCaseEligibilityVerified,
} from './assembly-gates';
import type { CaseAssemblyContext } from './assembly-gates';

function baseCase(overrides: Partial<CaseAssemblyContext> = {}): CaseAssemblyContext {
  return {
    id: 'case-1',
    tenantId: 'tenant-1',
    caseRef: 'CASE-1',
    payerId: 'payer-1',
    coverageId: null,
    visitId: 'visit-1',
    patientId: 'patient-1',
    encounterId: null,
    status: CaseStatus.Approved,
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
    visit: {
      id: 'visit-1',
      tenantId: 'tenant-1',
      eligibilityState: EligibilityOutcome.Eligible,
      eligibilityReference: '22222222-2222-4222-8222-222222222222',
      createdAt: new Date(),
      updatedAt: new Date(),
      deletedAt: null,
    },
    eligibilityReference: '22222222-2222-4222-8222-222222222222',
    diagnoses: [
      {
        id: 'dx-1',
        tenantId: 'tenant-1',
        encounterId: null,
        caseId: 'case-1',
        code: 'J02.9',
        description: 'Pharyngitis',
        type: DiagnosisType.Principal,
        isPrimary: true,
        ordinal: 1,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
        createdBy: '',
        updatedBy: '',
      },
    ],
    serviceLines: [
      {
        id: 'sl-1',
        tenantId: 'tenant-1',
        encounterId: null,
        caseId: 'case-1',
        activityId: 'ACT-1',
        code: '99213',
        codeSystem: 'CPT',
        description: 'Visit',
        quantity: { toString: () => '1' } as unknown as CaseAssemblyContext['serviceLines'][0]['quantity'],
        netAed: { toString: () => '150' } as unknown as CaseAssemblyContext['serviceLines'][0]['netAed'],
        clinicianId: 'DHA-P-1234567',
        authRequired: false,
        docReady: true,
        priorAuthorizationId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
        createdBy: '',
        updatedBy: '',
      },
    ],
    documentationQueries: [],
    ...overrides,
  } as CaseAssemblyContext;
}

describe('assembly-gates (WP-71)', () => {
  it('collectUpstreamBlockers passes clean case', () => {
    expect(collectUpstreamBlockers(baseCase())).toEqual([]);
  });

  it('blocks open documentation query with QUERY_OPEN', () => {
    const blockers = collectUpstreamBlockers(
      baseCase({
        documentationQueries: [
          {
            id: 'q-1',
            tenantId: 'tenant-1',
            caseId: 'case-1',
            reason: 'missing MDM',
            status: QueryStatus.Open,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
      }),
    );
    expect(blockers[0]).toMatch(/^QUERY_OPEN:/);
  });

  it('blocks answered documentation query with QUERY_ANSWERED', () => {
    const blockers = collectUpstreamBlockers(
      baseCase({
        documentationQueries: [
          {
            id: 'q-2',
            tenantId: 'tenant-1',
            caseId: 'case-1',
            reason: 'MissingMDM',
            status: QueryStatus.Answered,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
      }),
    );
    expect(blockers[0]).toMatch(/^QUERY_ANSWERED:/);
  });

  it('does not block closed documentation queries', () => {
    const blockers = openDocumentationQueryBlockers(
      baseCase({
        documentationQueries: [
          {
            id: 'q-3',
            tenantId: 'tenant-1',
            caseId: 'case-1',
            reason: 'MissingMDM',
            status: QueryStatus.Closed,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
      }),
    );
    expect(blockers).toEqual([]);
  });

  it('blocks when no service lines', () => {
    const blockers = collectUpstreamBlockers(baseCase({ serviceLines: [] }));
    expect(blockers.some((b) => b.includes('service lines'))).toBe(true);
  });

  it('blocks when no diagnoses', () => {
    const blockers = collectUpstreamBlockers(baseCase({ diagnoses: [] }));
    expect(blockers.some((b) => b.toLowerCase().includes('diagnos'))).toBe(true);
  });

  it('blocks doc_ready=false per line', () => {
    const caseRow = baseCase();
    caseRow.serviceLines[0].docReady = false;
    expect(collectUpstreamBlockers(caseRow).some((b) => b.includes('doc_ready'))).toBe(true);
  });

  it('blocks auth-required line without prior auth id', () => {
    const caseRow = baseCase();
    caseRow.serviceLines[0].authRequired = true;
    caseRow.serviceLines[0].priorAuthorizationId = null;
    expect(
      collectUpstreamBlockers(caseRow).some((b) =>
        b.toLowerCase().includes('authorization'),
      ),
    ).toBe(true);
  });

  it('assertCaseApproved rejects non-Approved', () => {
    expect(assertCaseApproved(baseCase({ status: CaseStatus.Pending }))[0]).toMatch(
      /INVALID_STATE_TRANSITION/,
    );
  });

  it('eligibility gate requires Eligible/Bypassed and matching non-blank check refs', () => {
    expect(() =>
      assertCaseEligibilityVerified(
        baseCase({ visit: { ...baseCase().visit!, eligibilityState: EligibilityOutcome.Pending } }),
      ),
    ).toThrow();
    expect(() =>
      assertCaseEligibilityVerified(baseCase({ eligibilityReference: '' })),
    ).toThrow();
    expect(() =>
      assertCaseEligibilityVerified(
        baseCase({
          eligibilityReference: '33333333-3333-4333-8333-333333333333',
        }),
      ),
    ).toThrow();
    expect(() => assertCaseEligibilityVerified(baseCase())).not.toThrow();
  });

  it('openDocumentationQueryBlockers is reusable subset', () => {
    const q = {
      id: 'q-2',
      tenantId: 't',
      caseId: 'c',
      reason: 'r',
      status: QueryStatus.Open,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    expect(
      openDocumentationQueryBlockers(
        baseCase({
          documentationQueries: [q as CaseAssemblyContext['documentationQueries'][number]],
        }),
      ),
    ).toHaveLength(1);
  });
});
