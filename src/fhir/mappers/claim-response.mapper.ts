import type {
  ClaimSubmission,
  ClaimSubmissionStatus,
  Payer,
  ScrubFinding,
  ScrubSeverity,
} from '@prisma/client';
import * as idsys from '../constants/identifier-systems';
import * as codesys from '../constants/code-systems';
import { dump, tenantExtension } from '../types/base';
import {
  CLAIM_RESPONSE_PROFILE_URL,
  CLAIM_RESPONSE_PROFILE_VERSION,
  type FhirClaimResponse,
} from '../types/claim-response';

const CLAIM_SUBMISSION_ID = `${idsys.MEDEXA_NAMESPACE}/identifier/claim-submission-id`;
const CLAIM_RESPONSE_ID = `${idsys.MEDEXA_NAMESPACE}/identifier/claim-response-id`;

export type RejectionFinding = Pick<
  ScrubFinding,
  'id' | 'brvrRuleId' | 'object' | 'element' | 'message' | 'severity' | 'fix'
>;

export type ClaimSubmissionForResponseMapper = Pick<
  ClaimSubmission,
  | 'id'
  | 'tenantId'
  | 'caseId'
  | 'claimId'
  | 'status'
  | 'submittedAt'
  | 'acknowledgedAt'
  | 'createdAt'
  | 'updatedAt'
> & {
  payer: Pick<Payer, 'payerCode' | 'name'>;
  scrubFindings?: RejectionFinding[];
  patientId?: string | null;
  grossAed: { toString(): string } | number;
  patientShareAed: { toString(): string } | number;
  netAed: { toString(): string } | number;
};

function money(v: { toString(): string } | number): { value: number; currency: string } {
  return {
    value: Number(typeof v === 'number' ? v : v.toString()),
    currency: 'AED',
  };
}

function fhirOutcome(status: ClaimSubmissionStatus | string): string {
  const s = String(status);
  if (s === 'Acknowledged' || s === 'Submitted') return 'complete';
  if (s === 'Rejected') return 'error';
  if (s === 'Scrubbing') return 'queued';
  return 'partial';
}

function fhirStatus(status: ClaimSubmissionStatus | string): string {
  const s = String(status);
  if (s === 'Rejected') return 'active';
  if (s === 'Scrubbing') return 'draft';
  return 'active';
}

function noteType(severity: ScrubSeverity | string): string {
  const s = String(severity).toLowerCase();
  if (s === 'error' || s === 'fatal') return 'display';
  if (s === 'warning') return 'print';
  return 'display';
}

/**
 * WP-36 — ClaimSubmission + rejection findings → FHIR ClaimResponse
 * (read-only; no side effects).
 */
export function claimSubmissionToClaimResponse(
  submission: ClaimSubmissionForResponseMapper,
): Record<string, unknown> {
  const findings = submission.scrubFindings ?? [];
  const patientId = submission.patientId ?? submission.caseId;
  const created =
    submission.acknowledgedAt?.toISOString() ??
    submission.submittedAt?.toISOString() ??
    submission.updatedAt.toISOString();

  const processNote = findings.map((f, idx) => ({
    number: idx + 1,
    type: noteType(f.severity),
    text: f.message,
  }));

  const error =
    String(submission.status) === 'Rejected'
      ? findings.map((f) => ({
          code: {
            coding: [
              {
                system: `${codesys.MEDEXA_NAMESPACE}/CodeSystem/brvr-rule`,
                code: f.brvrRuleId,
                display: f.message,
              },
            ],
            text: f.message,
          },
          expression: [f.element ? `${f.object}.${f.element}` : f.object],
        }))
      : [];

  const resource: FhirClaimResponse = {
    resourceType: 'ClaimResponse',
    id: submission.id,
    meta: {
      versionId: CLAIM_RESPONSE_PROFILE_VERSION,
      profile: [CLAIM_RESPONSE_PROFILE_URL],
    },
    identifier: [
      { system: CLAIM_RESPONSE_ID, value: submission.id, use: 'usual' },
      { system: CLAIM_SUBMISSION_ID, value: submission.id, use: 'secondary' },
      {
        system: `${idsys.MEDEXA_NAMESPACE}/identifier/claim-id`,
        value: submission.claimId,
        use: 'official',
      },
    ],
    status: fhirStatus(submission.status),
    type: {
      coding: [{ system: codesys.CLAIM_TYPE, code: 'professional' }],
    },
    use: 'claim',
    patient: {
      reference: `Patient/${patientId}`,
      identifier: { system: idsys.PATIENT_ID, value: patientId },
    },
    created,
    insurer: {
      identifier: { system: codesys.PAYER, value: submission.payer.payerCode },
      display: submission.payer.name,
    },
    request: {
      reference: `Claim/${submission.caseId}`,
      identifier: { system: idsys.CASE_REF, value: submission.claimId },
    },
    outcome: fhirOutcome(submission.status),
    disposition: String(submission.status),
    item: [
      {
        itemSequence: 1,
        noteNumber: processNote.map((n) => n.number),
        adjudication: [
          {
            category: { coding: [{ code: 'submitted', display: 'Submitted' }] },
            amount: money(submission.grossAed),
          },
          {
            category: { coding: [{ code: 'benefit', display: 'Benefit' }] },
            amount: money(submission.netAed),
          },
          {
            category: {
              coding: [{ code: 'copay', display: 'Patient Share' }],
            },
            amount: money(submission.patientShareAed),
          },
        ],
      },
    ],
    error: error.length ? error : undefined,
    processNote: processNote.length ? processNote : undefined,
    total: [
      {
        category: { coding: [{ code: 'submitted', display: 'Submitted' }] },
        amount: money(submission.grossAed),
      },
      {
        category: { coding: [{ code: 'benefit', display: 'Benefit' }] },
        amount: money(submission.netAed),
      },
    ],
    extension: [tenantExtension(submission.tenantId)],
  };

  return dump(resource as unknown as Record<string, unknown>);
}
