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

export type CaseAssemblyContext = Case & {
  payer: Payer;
  coverage: (Coverage & { tpa: Tpa | null }) | null;
  visit: Visit | null;
  diagnoses: Diagnosis[];
  serviceLines: ServiceLine[];
  documentationQueries: DocumentationQuery[];
};

const ELIGIBLE_STATES: EligibilityOutcome[] = [
  EligibilityOutcome.Eligible,
  EligibilityOutcome.Bypassed,
];

export function assertCaseEligibilityVerified(caseRow: CaseAssemblyContext): void {
  if (!caseRow.visit) {
    throw new EligibilityGateError(EligibilityOutcome.Pending);
  }
  if (!ELIGIBLE_STATES.includes(caseRow.visit.eligibilityState)) {
    throw new EligibilityGateError(caseRow.visit.eligibilityState);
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
