/**
 * Five conceptual sources, four registers (LLD §3.3.10 / WP-99–106).
 *
 * Executable (conditions; Pass/Fail/Warning): `rule` (Medexa + Learned), `admission_rule`.
 * Citation (no conditions; always Pass): `regulatory_rule`, `brvr_rule`.
 * BRVR enforcement is Submission scrub / EDCH XML, not Group K matching.
 * WorkflowStep is only Eligibility | Pre-Authorization — never Reconciliation.
 */

export const WORKFLOW_STEPS = ['Eligibility', 'Pre-Authorization'] as const;
export type WorkflowStep = (typeof WORKFLOW_STEPS)[number];

export const RULE_SOURCES = {
  MEDEXA: 'Medexa',
  LEARNED: 'Learned',
} as const;

export const CITATION_SOURCES = {
  MEDEXA: 'MEDEXA',
  REGULATORY: 'REGULATORY',
  INPATIENT: 'INPATIENT',
  LEARNED: 'LEARNED',
  BRVR: 'BRVR',
} as const;

export const RULE_STATUS = {
  ACTIVE: 'Active',
  UNDER_REVIEW: 'Under review',
  RETIRED: 'Retired',
} as const;

export const LAYER_OUTCOME = {
  PASS: 'Pass',
  FAIL: 'Fail',
  WARNING: 'Warning',
} as const;

export type LayerOutcome = (typeof LAYER_OUTCOME)[keyof typeof LAYER_OUTCOME];

export const RULE_LAYER = {
  MEDEXA_BUSINESS: 'MedexaBusiness',
  REGULATORY: 'Regulatory',
} as const;

export const REGULATORY_CATEGORY = {
  CLAIMS_PROCEDURE: 'claims-procedure',
} as const;

export const ECLAIM_TX = {
  PRIOR_REQUEST: 'Prior.Request',
  CLAIM_SUBMISSION: 'Claim.Submission',
} as const;

export interface Scoreable {
  tenantId: string | null;
  payer: string | null;
  condition: string;
}

export interface ExecutableRule extends Scoreable {
  id: string;
  code: string;
  kind: 'rule' | 'admission';
  source: 'Medexa' | 'Learned';
  workflowStep: string;
  scope: string;
  handling: string;
  status: string;
  addedFrom: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  deletedAt: Date | null;
  provenance: string;
  createdBy: string;
  updatedBy: string;
}

export interface RuleVersionSnap {
  id: string;
  ruleId: string;
  version: number;
  rulesetVersion: string;
  effectiveDate: string;
  effectiveTo: string | null;
  condition: string;
  outcome: string;
  reasonCode: string;
  text: string | null;
}

export interface RegulatoryRow {
  id: string;
  key: string;
  category: string;
  title: string;
  shortLabel: string | null;
  citation: string;
  summary: string;
}

export interface BrvrRow {
  id: string;
  eclVrId: string;
  object: string;
  element: string;
  rule: string;
  transactions: string[];
  local: boolean;
}

export interface ResolutionCategoryRow {
  key: string;
  label: string;
  rulesEngineChange: boolean;
  sortOrder: number;
}

export interface DivergenceRow {
  id: string;
  tenantId: string;
  caseId: string | null;
  agent: string;
  payer: string;
  status: string;
}

export interface DivergenceResolutionRow {
  id: string;
  tenantId: string;
  divergenceId: string;
  categoryKey: string;
  notes: string;
  rulesEngineChange: boolean;
  createdRuleId: string | null;
  resolvedBy: string;
}

export const RESOLUTION_CATEGORIES: readonly ResolutionCategoryRow[] = [
  { key: 'agent-gap', label: 'Agent gap', rulesEngineChange: true, sortOrder: 0 },
  { key: 'new-payer-rule', label: 'New payer rule', rulesEngineChange: true, sortOrder: 1 },
  { key: 'provider-workflow-issue', label: 'Provider workflow issue', rulesEngineChange: false, sortOrder: 2 },
  { key: 'coding-data-issue', label: 'Coding data issue', rulesEngineChange: false, sortOrder: 3 },
  { key: 'missing-document-issue', label: 'Missing document issue', rulesEngineChange: false, sortOrder: 4 },
  { key: 'human-reviewer-correction', label: 'Human reviewer correction', rulesEngineChange: false, sortOrder: 5 },
  { key: 'payer-clearinghouse-ambiguity', label: 'Payer/clearinghouse ambiguity', rulesEngineChange: false, sortOrder: 6 },
  { key: 'no-action-required', label: 'No action required', rulesEngineChange: false, sortOrder: 7 },
];

export function toDateOnly(value: Date | string): string {
  if (typeof value === 'string') return value.slice(0, 10);
  return value.toISOString().slice(0, 10);
}

export function normalizeWorkflowStep(value: string | undefined | null): string | null {
  if (!value) return null;
  if ((WORKFLOW_STEPS as readonly string[]).includes(value)) return value;
  const key = value.trim().toLowerCase().replace(/-/g, '_').replace(/ /g, '_');
  const aliases: Record<string, WorkflowStep> = {
    eligibility: 'Eligibility',
    preauth: 'Pre-Authorization',
    pre_auth: 'Pre-Authorization',
    pre_authorization: 'Pre-Authorization',
    prior_auth: 'Pre-Authorization',
  };
  return aliases[key] ?? value;
}

export function workflowStepFromRuleSetKey(ruleSetKey: string): WorkflowStep {
  const key = ruleSetKey.trim().toLowerCase();
  if (key.startsWith('eligib')) return 'Eligibility';
  return 'Pre-Authorization';
}

/**
 * Re-export the evaluator's result/input types so pre-auth services can
 * import them from the canonical `types` barrel without coupling to the
 * evaluator's internal module structure.
 */
export type { RuleEvaluationResult, RuleEvaluationInput } from './rules.evaluator';
