import {
  CaseStatus,
  EligibilityOutcome,
  QueryStatus,
  type Case,
  type Coverage,
  type Diagnosis,
  type DocumentationQuery,
  type Payer,
  type ServiceLine,
  type Visit,
  type Tpa,
} from '@prisma/client';

export type CaseAssemblyContext = Pick<
  Case,
  | 'id'
  | 'tenantId'
  | 'caseRef'
  | 'payerId'
  | 'coverageId'
  | 'visitId'
  | 'patientId'
  | 'encounterId'
  | 'status'
  | 'submissionStatus'
  | 'eligibilityReference'
  | 'createdAt'
  | 'updatedAt'
  | 'deletedAt'
  | 'createdBy'
  | 'updatedBy'
> & {
  payer: Pick<
    Payer,
    | 'id'
    | 'payerCode'
    | 'name'
    | 'license'
    | 'active'
    | 'createdAt'
    | 'updatedAt'
    | 'deletedAt'
  >;
  coverage:
    | (Pick<
        Coverage,
        | 'id'
        | 'tenantId'
        | 'payerId'
        | 'tpaId'
        | 'memberId'
        | 'createdAt'
        | 'updatedAt'
        | 'deletedAt'
      > & {
        tpa: Pick<
          Tpa,
          | 'id'
          | 'tpaCode'
          | 'name'
          | 'active'
          | 'createdAt'
          | 'updatedAt'
          | 'deletedAt'
        > | null;
      })
    | null;
  visit: Pick<
    Visit,
    | 'id'
    | 'tenantId'
    | 'eligibilityState'
    | 'eligibilityReference'
    | 'createdAt'
    | 'updatedAt'
    | 'deletedAt'
  > | null;
  diagnoses: Array<
    Pick<
      Diagnosis,
      | 'id'
      | 'tenantId'
      | 'caseId'
      | 'encounterId'
      | 'code'
      | 'description'
      | 'type'
      | 'isPrimary'
      | 'ordinal'
      | 'createdBy'
      | 'updatedBy'
      | 'createdAt'
      | 'updatedAt'
      | 'deletedAt'
    >
  >;
  serviceLines: Array<
    Pick<
      ServiceLine,
      | 'id'
      | 'activityId'
      | 'code'
      | 'codeSystem'
      | 'description'
      | 'quantity'
      | 'netAed'
      | 'clinicianId'
      | 'authRequired'
      | 'docReady'
      | 'priorAuthorizationId'
      | 'encounterId'
      | 'caseId'
      | 'createdAt'
      | 'updatedAt'
      | 'deletedAt'
      | 'createdBy'
      | 'updatedBy'
    >
  >;
  documentationQueries: Array<
    Pick<
      DocumentationQuery,
      | 'id'
      | 'tenantId'
      | 'caseId'
      | 'reason'
      | 'status'
      | 'createdAt'
      | 'updatedAt'
    >
  >;
};

const ELIGIBLE_STATES = new Set<string>([
  EligibilityOutcome.Eligible,
  EligibilityOutcome.Bypassed,
  // TypeORM / API SCREAMING_SNAKE variants (same Visit column before sync)
  'ELIGIBLE',
  'BYPASSED',
]);

export function assertCaseEligibilityVerified(caseRow: CaseAssemblyContext): void {
  if (!caseRow.visit) {
    throw new EligibilityGateError(EligibilityOutcome.Pending);
  }
  const state = String(caseRow.visit.eligibilityState ?? '');
  if (!ELIGIBLE_STATES.has(state)) {
    throw new EligibilityGateError(
      (caseRow.visit.eligibilityState as EligibilityOutcome) ??
        EligibilityOutcome.Pending,
    );
  }
  // WP-168: Case must carry the Visit's department-scoped EligibilityCheck id.
  const visitRef = caseRow.visit.eligibilityReference?.trim() ?? '';
  const caseRef = caseRow.eligibilityReference?.trim() ?? '';
  if (caseRef && visitRef && caseRef !== visitRef) {
    throw new EligibilityGateError(EligibilityOutcome.Pending);
  }
}

export class EligibilityGateError extends Error {
  constructor(readonly currentState: EligibilityOutcome) {
    super(`Visit eligibility state is ${currentState}`);
    this.name = 'EligibilityGateError';
  }
}

export function openDocumentationQueryBlockers(
  caseRow: CaseAssemblyContext,
): string[] {
  return caseRow.documentationQueries
    .filter((q) => q.status === QueryStatus.Open)
    .map(
      (q) =>
        `QUERY_OPEN: unresolved documentation query ${q.id} (${q.reason}) is still open.`,
    );
}

export function collectUpstreamBlockers(caseRow: CaseAssemblyContext): string[] {
  const blockers = openDocumentationQueryBlockers(caseRow);
  const serviceLines = caseRow.serviceLines;

  if (serviceLines.length === 0) {
    blockers.push('DOMAIN_RULE_VIOLATION: Case has no service lines to bill.');
  }
  if (caseRow.diagnoses.length === 0) {
    blockers.push('DOMAIN_RULE_VIOLATION: Case has no diagnoses.');
  }

  for (const line of serviceLines) {
    if (!line.docReady) {
      blockers.push(
        `DOMAIN_RULE_VIOLATION: Service line ${line.activityId} (${line.code}) has an ` +
          'unresolved documentation query (doc_ready=False).',
      );
    }
    if (line.authRequired && !line.priorAuthorizationId) {
      blockers.push(
        `DOMAIN_RULE_VIOLATION: Service line ${line.activityId} (${line.code}) requires ` +
          'prior authorization but carries no authorization reference.',
      );
    }
  }

  return blockers;
}

export function assertCaseApproved(caseRow: CaseAssemblyContext): string[] {
  if (caseRow.status !== CaseStatus.Approved) {
    return [
      `INVALID_STATE_TRANSITION: Case is not reviewer-approved yet (status=${caseRow.status}).`,
    ];
  }
  return [];
}
