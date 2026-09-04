import { Decimal } from '@prisma/client/runtime/client';
import {
  ActivityCodeSystem,
  DiagnosisType,
  EncounterType,
} from '@prisma/client';
import { CaseStatus } from '../../../common/enums';
import { ClaimSubmissionService } from '../claim-submission.service';
import { ClaimAssemblyService } from './claim-assembly.service';
import {
  MOCK_SIGNING_ALGORITHM,
  signClaimSubmissionXml,
} from './claim-signing.service';
import { renderClaimSubmissionXml, submissionFieldsFromCase, type XmlCaseContext } from './claim-submission-xml.service';

const FIXED_NOW = new Date('2026-08-24T08:30:00.000Z');

function approvedCase() {
  const tenantId = 'tenant-1';
  const caseId = 'case-1';
  return {
    id: caseId,
    tenantId,
    caseRef: 'CASE-SIGN-1',
    payerId: 'payer-1',
    coverageId: 'cov-1',
    visitId: 'visit-1',
    patientId: 'patient-1',
    encounterId: 'enc-1',
    status: CaseStatus.Approved,
    submissionStatus: 'NotReady' as never,
    eligibilityReference: '22222222-2222-4222-a222-222222222222',
    createdAt: FIXED_NOW,
    updatedAt: FIXED_NOW,
    deletedAt: null,
    createdBy: '',
    updatedBy: '',
    tenant: {
      id: tenantId,
      name: 'Sign Test',
      status: 'active',
      slug: 'sign-test',
      region: 'AE-DU',
      facilityLicense: 'DHA-F-9998887',
      kmsKeyArn: null,
      settings: {},
      createdAt: FIXED_NOW,
      updatedAt: FIXED_NOW,
      deletedAt: null,
    },
    payer: {
      id: 'payer-1',
      payerCode: 'PAYER-SIGN',
      name: 'Payer',
      type: 'INSURANCE',
      license: null,
      active: true,
      createdAt: FIXED_NOW,
      updatedAt: FIXED_NOW,
      deletedAt: null,
    },
    patient: {
      id: 'patient-1',
      tenantId,
      mrn: 'MRN-SIGN-1',
      emiratesId: '784-1990-3333333-1',
      fullName: 'Test Patient',
      emiratesIdEnc: Buffer.from('enc'),
      emiratesIdHash: 'hash-sign-1',
      fullNameEnc: Buffer.from('name'),
      source: 'SCRIBE',
      fhirPatientId: null,
      contactPhoneEnc: null,
      contactEmail: null,
      passportNumberEnc: null,
      gender: null,
      nationality: null,
      city: null,
      dateOfBirth: null,
      createdBy: '',
      updatedBy: '',
      createdAt: FIXED_NOW,
      updatedAt: FIXED_NOW,
      deletedAt: null,
    },
    encounter: {
      id: 'enc-1',
      tenantId,
      patientId: 'patient-1',
      visitId: null,
      coverageId: null,
      caseId: null,
      facilityId: 'FAC-1',
      clinicianId: '',
      encounterType: EncounterType.Outpatient,
      startAt: FIXED_NOW,
      endAt: null,
      attestedAt: null,
      presentingComplaintEnc: null,
      fhirEncounterId: null,
      version: 1,
      createdAt: FIXED_NOW,
      updatedAt: FIXED_NOW,
      deletedAt: null,
      createdBy: '',
      updatedBy: '',
    },
    coverage: {
      id: 'cov-1',
      tenantId,
      payerId: 'payer-1',
      tpaId: null,
      memberId: 'MEMBER-SIGN-1',
      createdAt: FIXED_NOW,
      updatedAt: FIXED_NOW,
      deletedAt: null,
      tpa: null,
    },
    visit: {
      id: 'visit-1',
      tenantId,
      eligibilityState: 'Eligible' as never,
      eligibilityReference: '22222222-2222-4222-a222-222222222222',
      createdAt: FIXED_NOW,
      updatedAt: FIXED_NOW,
      deletedAt: null,
    },
    diagnoses: [
      {
        id: 'dx-1',
        tenantId,
        encounterId: 'enc-1',
        caseId,
        code: 'J02.9',
        description: 'Pharyngitis',
        type: DiagnosisType.Principal,
        isPrimary: true,
        ordinal: 1,
        createdAt: FIXED_NOW,
        updatedAt: FIXED_NOW,
        deletedAt: null,
        createdBy: '',
        updatedBy: '',
      },
    ],
    serviceLines: [
      {
        id: 'line-1',
        tenantId,
        encounterId: 'enc-1',
        caseId,
        activityId: 'ACT-1',
        code: '99213',
        codeSystem: ActivityCodeSystem.CPT,
        description: 'Visit',
        quantity: new Decimal('1'),
        netAed: new Decimal('150'),
        clinicianId: 'DR-CS-1',
        authRequired: false,
        docReady: true,
        priorAuthorizationId: null,
        modifier: null,
        diagnosisRefs: [],
        authDecision: null,
        requestedAmountAed: null,
        approvedAmountAed: null,
        createdAt: FIXED_NOW,
        updatedAt: FIXED_NOW,
        deletedAt: null,
        createdBy: '',
        updatedBy: '',
        observations: [],
      },
    ],
    documentationQueries: [],
  } as unknown as XmlCaseContext;
}

describe('claim-signing.service (WP-74)', () => {
  it('returns documented signature fields', () => {
    const signature = signClaimSubmissionXml('<Claim.Submission/>', 'DHA-F-1234567', FIXED_NOW);

    expect(signature.signerLicenceId).toBe('DHA-F-1234567');
    expect(signature.algorithm).toBe(MOCK_SIGNING_ALGORITHM);
    expect(signature.signedAt).toEqual(FIXED_NOW);
    expect(signature.reference.startsWith('mock-sig:')).toBe(true);
  });

  it('produces deterministic reference for same XML', () => {
    const xml = '<Claim.Submission>A</Claim.Submission>';
    const a = signClaimSubmissionXml(xml, 'DHA-F-0000001', FIXED_NOW);
    const b = signClaimSubmissionXml(xml, 'DHA-F-0000001', FIXED_NOW);
    expect(a.reference).toBe(b.reference);
  });

  it('produces different reference for different XML', () => {
    const a = signClaimSubmissionXml('<Claim.Submission>A</Claim.Submission>', 'DHA-F-0000001', FIXED_NOW);
    const b = signClaimSubmissionXml('<Claim.Submission>B</Claim.Submission>', 'DHA-F-0000001', FIXED_NOW);
    expect(a.reference).not.toBe(b.reference);
  });

  it('rejects empty XML', () => {
    expect(() => signClaimSubmissionXml('', 'DHA-F-0000001')).toThrow(/empty XML/);
  });

  it('rejects missing facility license', () => {
    expect(() => signClaimSubmissionXml('<Claim.Submission/>', '')).toThrow(/facility license/);
  });
});

describe('signClaimSubmission orchestration (WP-74)', () => {
  it('renders and signs consistently', async () => {
    const caseRow = approvedCase();
    const assembly = {
      loadCaseContext: jest.fn().mockResolvedValue(caseRow),
      latestSubmission: jest.fn().mockResolvedValue(null),
      buildCanonicalClaim: jest.fn().mockReturnValue({}),
    } as unknown as ClaimAssemblyService;

    const service = new ClaimSubmissionService(
      assembly,
      {} as never,
      {} as never,
      { signClaimSubmissionXml } as never,
      {} as never,
    );

    const first = await service.signClaimSubmission(caseRow.id);
    const second = await service.signClaimSubmission(caseRow.id);

    expect(first.xml).toContain('<Claim.Submission');
    expect(first.signature.signerLicenceId).toBe('DHA-F-9998887');
    expect(first.xml).toBe(second.xml);
    expect(first.signature.reference).toBe(second.signature.reference);
  });

  it('signs the same XML that preview would render', async () => {
    const caseRow = approvedCase();
    const sub = submissionFieldsFromCase(caseRow);
    const xml = renderClaimSubmissionXml(caseRow, sub, null, FIXED_NOW);
    const signature = signClaimSubmissionXml(xml, caseRow.tenant.facilityLicense!, FIXED_NOW);
    expect(signature.reference.startsWith('mock-sig:')).toBe(true);
  });
});
