/**
 * Group K + Pre-Auth enums — LLD Title Case is the DB vocabulary.
 * API SCREAMING_SNAKE is projected at the HTTP edge (see mappers).
 *
 * Core CS: single source of truth for domain values; adapters at boundaries
 * (hexagonal / ports-and-adapters) so the engine never branches on wire formats.
 */
export enum RuleStatus {
  ACTIVE = 'Active',
  UNDER_REVIEW = 'Under review',
  RETIRED = 'Retired',
}

/** Physical column on `rule` table (LLD §3.3.10) — two values only. */
export enum RuleSource {
  MEDEXA = 'Medexa',
  LEARNED = 'Learned',
}

/** API Spec §4.8 / §5.10 citation sources across all registers. */
export enum CitationSource {
  MEDEXA = 'MEDEXA',
  REGULATORY = 'REGULATORY',
  INPATIENT = 'INPATIENT',
  LEARNED = 'LEARNED',
  BRVR = 'BRVR',
}

export enum RuleLayer {
  MEDEXA_BUSINESS = 'MedexaBusiness',
  REGULATORY = 'Regulatory',
  LEARNED = 'Learned',
}

export enum RuleLayerOutcome {
  PASS = 'Pass',
  FAIL = 'Fail',
  WARNING = 'Warning',
}

export enum WorkflowStep {
  ELIGIBILITY = 'Eligibility',
  PRE_AUTHORIZATION = 'Pre-Authorization',
}

/** API PreAuthStatus / AuthRequirement-ish wire values (Title Case for DB). */
export enum AuthRequirement {
  REQUIRED = 'Required',
  NOT_REQUIRED = 'NotRequired',
  CONDITIONAL = 'Conditional',
  UNABLE_TO_DETERMINE = 'UnableToDetermine',
  MANUAL_VERIFICATION = 'ManualVerification',
}

export enum DocumentState {
  PROVIDED = 'Provided',
  MISSING = 'Missing',
  REQUESTED = 'Requested',
  UNAVAILABLE = 'Unavailable',
}

export enum ConflictSeverity {
  BLOCKING = 'BLOCKING',
  ADVISORY = 'ADVISORY',
}

/** Lookup keys — LLD models these as a table, not an ENUM. */
export enum ResolutionCategoryKey {
  AGENT_GAP = 'agent-gap',
  NEW_PAYER_RULE = 'new-payer-rule',
  PROVIDER_WORKFLOW_ISSUE = 'provider-workflow-issue',
  CODING_DATA_ISSUE = 'coding-data-issue',
  MISSING_DOCUMENT_ISSUE = 'missing-document-issue',
  HUMAN_REVIEWER_CORRECTION = 'human-reviewer-correction',
  PAYER_CLEARINGHOUSE_AMBIGUITY = 'payer-clearinghouse-ambiguity',
  NO_ACTION_REQUIRED = 'no-action-required',
}

export const RULES_ENGINE_CHANGE_KEYS = new Set<string>([
  ResolutionCategoryKey.AGENT_GAP,
  ResolutionCategoryKey.NEW_PAYER_RULE,
]);

/** Worst-wins monoid over layer outcomes (Fail > Warning > Pass). */
const SEVERITY: Record<string, number> = {
  [RuleLayerOutcome.PASS]: 0,
  [RuleLayerOutcome.WARNING]: 1,
  [RuleLayerOutcome.FAIL]: 2,
};

export function combineOutcomes(outcomes: Iterable<string>): RuleLayerOutcome {
  let best = RuleLayerOutcome.PASS;
  let bestScore = 0;
  for (const outcome of outcomes) {
    const score = SEVERITY[outcome] ?? SEVERITY[RuleLayerOutcome.FAIL];
    if (score > bestScore) {
      bestScore = score;
      best = outcome as RuleLayerOutcome;
    }
  }
  return best;
}

/*
  Cross-layer precedence used to live here. It now lives in
  `src/modules/rules/domain/precedence.ts` (`resolvePrecedence`), because this
  file is a vocabulary module imported by controllers and wire mappers, and
  decision logic reachable from the HTTP edge is how the old resolver ended up
  being called through an inline `require()`.

  The move was not a relocation only. The previous implementation raised a
  conflict whenever a higher-precedence layer passed while a lower one objected
  — i.e. on every ordinary Medexa business-rule block — and then forced the
  overall outcome to Fail with escalation. That made `CONFLICTING_INFORMATION`
  the default reason code and left the routine block paths unreachable. See the
  new module's header for the corrected semantics.

  `combineOutcomes` above stays: it is the correct fold *within* a single layer,
  where all rules have equal standing.
*/

/** Project LLD status + dates onto API ACTIVE|SCHEDULED|RETIRED. */
export function toApiRuleStatus(
  status: string,
  effectiveFrom?: Date | null,
  asOf: Date = new Date(),
): 'ACTIVE' | 'SCHEDULED' | 'RETIRED' | 'UNDER_REVIEW' {
  if (status === RuleStatus.RETIRED) return 'RETIRED';
  if (status === RuleStatus.UNDER_REVIEW) return 'UNDER_REVIEW';
  if (effectiveFrom && startOfDay(effectiveFrom) > startOfDay(asOf)) {
    return 'SCHEDULED';
  }
  return 'ACTIVE';
}

export function citationSourceForRuleSource(source: string): CitationSource {
  if (source === RuleSource.LEARNED) return CitationSource.LEARNED;
  return CitationSource.MEDEXA;
}

function startOfDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}
