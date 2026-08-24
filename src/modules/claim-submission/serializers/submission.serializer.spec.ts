import { randomUUID } from 'crypto';
import { ClaimSubmissionStatus, ScrubSeverity } from '@prisma/client';
import { serializeClaimSubmission, type SubmissionRow } from './submission.serializer';

function money(n: string) {
  return { toString: () => n };
}

function row(overrides: Partial<SubmissionRow> = {}): SubmissionRow {
  const now = new Date('2026-08-24T10:00:00.000Z');
  return {
    id: 'sub-1',
    tenantId: 't1',
    caseId: 'c1',
    claimId: 'CASE-1',
    payerId: 'p1',
    tpaId: null,
    grossAed: money('150.00') as SubmissionRow['grossAed'],
    patientShareAed: money('0.00') as SubmissionRow['patientShareAed'],
    netAed: money('150.00') as SubmissionRow['netAed'],
    status: ClaimSubmissionStatus.Submitted,
    scrubFlags: 0,
    dispositionFlag: 'PRODUCTION',
    paymentReference: null,
    submittedAt: now,
    acknowledgedAt: null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    createdBy: '',
    updatedBy: '',
    scrubFindings: [],
    eclaimPayloads: [
      {
        id: 'pay-1',
        tenantId: 't1',
        claimSubmissionId: 'sub-1',
        transactionType: 'Claim_Submission' as never,
        senderId: 'DHA-F-1',
        receiverId: 'INS1',
        payerId: 'INS1',
        xmlS3Key: 'eclaim/t1/sub-1/a.xml',
        signatureRef: 'mock-sig:abc',
        generatedAt: now,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
        createdBy: '',
        updatedBy: '',
      },
    ],
    resubmissions: [],
    ...overrides,
  } as SubmissionRow;
}

describe('submission.serializer', () => {
  it('exposes transactionReference from latest eclaim payload', () => {
    const data = serializeClaimSubmission(row());
    expect(data.transactionReference).toBe('pay-1');
    expect(data.apiStatus).toBe('SUBMITTED');
    expect(data.signature?.algorithm).toBeDefined();
    expect(data.rejection).toBeNull();
  });

  it('shows rejection only when apiStatus is REJECTED', () => {
    const rejected = row({
      status: ClaimSubmissionStatus.Rejected,
      acknowledgedAt: new Date('2026-08-24T11:00:00.000Z'),
      scrubFindings: [
        {
          id: 'f1',
          tenantId: 't1',
          claimSubmissionId: 'sub-1',
          brvrRuleId: 'ECL-VR-014',
          object: 'Claim',
          element: 'Gross',
          message: 'Gross too low',
          severity: ScrubSeverity.Blocker,
          fix: 'Recalculate',
          createdAt: new Date('2026-08-24T11:00:01.000Z'),
        },
      ],
    });
    const data = serializeClaimSubmission(rejected);
    expect(data.apiStatus).toBe('REJECTED');
    expect(data.rejection?.kind).toBe('FAILED_UPLOAD');
    expect(data.rejection?.findings).toHaveLength(1);
  });
});
