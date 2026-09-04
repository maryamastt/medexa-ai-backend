import { Decimal } from '@prisma/client/runtime/client';
import {
  ActivityCodeSystem,
  DiagnosisType,
  EncounterType,
  ResubmissionType,
} from '@prisma/client';
import { CaseStatus } from '../../../common/enums';
import {
  claimSubmissionXml,
  fmtDhpoDateTime,
  receiverIdForCase,
  renderClaimSubmissionXml,
  submissionFieldsFromCase,
  validateClaimSubmissionXml,
  type SubmissionXmlFields,
  type XmlCaseContext,
} from './claim-submission-xml.service';

const FIXED_NOW = new Date('2026-08-24T08:30:00.000Z');

function baseCase(overrides: Partial<XmlCaseContext> = {}): XmlCaseContext {
  const tenantId = 'tenant-1';
  const caseId = 'case-1';
  const payerId = 'payer-1';
  const patientId = 'patient-1';
  const encounterId = 'enc-1';

  const ctx: XmlCaseContext = {
    id: caseId,
    tenantId,
    caseRef: 'CASE-XML-1',
    payerId,
    coverageId: 'cov-1',
    visitId: 'visit-1',
    patientId,
    encounterId,
    status: CaseStatus.Approved,
    submissionStatus: 'NotReady' as never,
    eligibilityReference: 'elig-check-xml-1',
    createdAt: FIXED_NOW,
    updatedAt: FIXED_NOW,
    deletedAt: null,
    createdBy: '',
    updatedBy: '',
    tenant: {
      id: tenantId,
      name: 'Test Tenant',
      status: 'active',
      slug: 'test-tenant',
      region: 'AE-DU',
      facilityLicense: 'DHA-F-7654321',
      kmsKeyArn: null,
      settings: {},
      createdAt: FIXED_NOW,
      updatedAt: FIXED_NOW,
      deletedAt: null,
    },
    payer: {
      id: payerId,
      payerCode: 'INS900',
      name: 'XML Test Payer',
      type: 'INSURANCE',
      license: null,
      active: true,
      createdAt: FIXED_NOW,
      updatedAt: FIXED_NOW,
      deletedAt: null,
    },
    patient: {
      id: patientId,
      tenantId,
      mrn: 'MRN-XML-1',
      emiratesId: '784-1990-2222222-1',
      fullName: 'Fatima Al Suwaidi',
      emiratesIdEnc: Buffer.from('enc'),
      emiratesIdHash: 'hash-xml-1',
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
      id: encounterId,
      tenantId,
      patientId,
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
      payerId,
      tpaId: null,
      memberId: 'MEMBER-CASE-XML-1',
      createdAt: FIXED_NOW,
      updatedAt: FIXED_NOW,
      deletedAt: null,
      tpa: null,
    },
    visit: null,
    documentationQueries: [],
    diagnoses: [
      {
        id: 'dx-1',
        tenantId,
        encounterId,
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
        encounterId,
        caseId,
        activityId: 'ACT-1',
        code: '99213',
        codeSystem: ActivityCodeSystem.CPT,
        description: 'Visit',
        quantity: new Decimal('1.00'),
        netAed: new Decimal('150.00'),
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
    ...overrides,
  } as XmlCaseContext;
  return ctx;
}

function submission(caseRow: XmlCaseContext): SubmissionXmlFields {
  return submissionFieldsFromCase(caseRow);
}

describe('claim-submission-xml.service (WP-73)', () => {
  it('formats DHPO datetime in Asia/Dubai', () => {
    expect(fmtDhpoDateTime(FIXED_NOW)).toMatch(/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);
  });

  it('renders well-formed XSD-valid XML', () => {
    const caseRow = baseCase();
    const xml = renderClaimSubmissionXml(caseRow, submission(caseRow), null, FIXED_NOW);
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(validateClaimSubmissionXml(xml)).toEqual([]);
  });

  it('maps header and claim fields per LLD §4.3.1', () => {
    const caseRow = baseCase({ caseRef: 'CASE-XML-2' });
    const sub = submission(caseRow);
    const xml = claimSubmissionXml(caseRow, sub, null, FIXED_NOW);

    expect(xml).toContain('<SenderID>DHA-F-7654321</SenderID>');
    expect(xml).toContain('<ReceiverID>INS900</ReceiverID>');
    expect(xml).toContain(`<ID>${sub.claimId}</ID>`);
    expect(xml).toContain('<MemberID>MEMBER-CASE-XML-1</MemberID>');
    expect(xml).toContain('<PayerID>INS900</PayerID>');
    expect(xml).toContain('<ProviderID>DHA-F-7654321</ProviderID>');
    expect(xml).toContain('<EmiratesIDNumber>784-1990-2222222-1</EmiratesIDNumber>');
    expect(xml).toContain('<Gross>150.00</Gross>');
    expect(xml).toContain('<PatientShare>0.00</PatientShare>');
    expect(xml).toContain('<Net>150.00</Net>');
    expect(xml).toContain('<Type>1</Type>');
    expect(xml).toContain('<PatientID>MRN-XML-1</PatientID>');
    expect(xml).toContain('<Diagnosis><Type>Principal</Type>');
    expect(xml).toContain('<Type>3</Type>');
    expect(xml).toContain('<Clinician>DR-CS-1</Clinician>');
  });

  it('uses TPA code as ReceiverID when coverage is routed through TPA', () => {
    const caseRow = baseCase({
      coverage: {
        id: 'cov-1',
        tenantId: 'tenant-1',
        payerId: 'payer-1',
        tpaId: 'tpa-1',
        memberId: 'MEMBER-CASE-XML-1',
        createdAt: FIXED_NOW,
        updatedAt: FIXED_NOW,
        deletedAt: null,
        tpa: {
          id: 'tpa-1',
          tpaCode: 'TPA900',
          name: 'TPA',
          active: true,
          createdAt: FIXED_NOW,
          updatedAt: FIXED_NOW,
          deletedAt: null,
        },
      },
    });
    const sub = submission(caseRow);
    expect(receiverIdForCase(caseRow, sub)).toBe('TPA900');
    expect(claimSubmissionXml(caseRow, sub, null, FIXED_NOW)).toContain('<ReceiverID>TPA900</ReceiverID>');
  });

  it('includes Activity observations', () => {
    const caseRow = baseCase();
    caseRow.serviceLines[0].observations = [
      {
        id: 'obs-1',
        tenantId: caseRow.tenantId,
        serviceLineId: caseRow.serviceLines[0].id,
        obsType: 'Text',
        code: 'PresentingComplaint',
        value: 'Sore throat',
        valueType: null,
        fileS3Key: null,
        referralId: null,
        createdAt: FIXED_NOW,
        updatedAt: FIXED_NOW,
        deletedAt: null,
      },
    ];
    const xml = claimSubmissionXml(caseRow, submission(caseRow), null, FIXED_NOW);
    expect(xml).toContain('<Observation>');
    expect(xml).toContain('<Code>PresentingComplaint</Code>');
    expect(xml).toContain('<Value>Sore throat</Value>');
  });

  it('raises when encounter is missing', () => {
    const caseRow = baseCase({ encounter: null });
    expect(() => claimSubmissionXml(caseRow, submission(caseRow), null, FIXED_NOW)).toThrow(
      /no encounter/,
    );
  });

  it('rejects structurally broken XML', () => {
    const broken = '<Claim.Submission><Header></Header></Claim.Submission>';
    expect(validateClaimSubmissionXml(broken).length).toBeGreaterThan(0);
  });

  it('omits Resubmission element by default', () => {
    const caseRow = baseCase();
    const xml = claimSubmissionXml(caseRow, submission(caseRow), null, FIXED_NOW);
    expect(xml).not.toContain('<Resubmission>');
  });

  it('includes Resubmission element when supplied', () => {
    const caseRow = baseCase();
    const xml = renderClaimSubmissionXml(
      caseRow,
      submission(caseRow),
      {
        resubmissionType: ResubmissionType.Correction,
        comment: 'Corrected the clinician license format.',
        attachmentS3Key: 'eclaim/mock/attachment.pdf',
      },
      FIXED_NOW,
    );
    expect(xml).toContain('<Resubmission>');
    expect(xml).toContain('<Type>Correction</Type>');
    expect(xml).toContain('<Comment>Corrected the clinician license format.</Comment>');
    expect(xml).toContain('<Attachment>eclaim/mock/attachment.pdf</Attachment>');
  });
});
