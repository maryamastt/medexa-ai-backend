import {
  AuthRequirement,
  RuleLayer,
  RuleLayerOutcome,
} from '../../rules/constants/rule-enums';
import { resolvePrecedence } from '../../rules/domain/precedence';
import {
  PreauthDecisionCode,
  ReviewStatus,
  SubmissionStatus,
} from '../constants/preauth-enums';

/**
 * Pure assessment merge — functional core (no I/O).
 *
 * Within a layer, outcomes fold worst-wins (a commutative monoid: Fail >
 * Warning > Pass). Across layers they do not — see
 * `rules/domain/precedence.ts`.
 */

export interface LayerSummary {
  layer: string;
  outcome: string;
  ruleCount: number;
  needsEscalation?: boolean;
}

export interface PolicyLookupResult {
  requirement: string;
  policyId?: string | null;
  policyRef?: string | null;
  condition?: string | null;
  conditionEffect?: 'REQUIRES' | 'EXEMPTS' | null;
  manualVerificationContact?: string | null;
  requiredDocs: string[];
  found: boolean;
}

export interface DocGapSummary {
  label: string;
  kind: string;
  state: string;
}

export interface MergeInput {
  policy: PolicyLookupResult;
  layerSummaries: LayerSummary[];
  missingDocCount: number;
  eligibilityAuthRequired?: boolean | null;
  policyConditionFailed?: boolean;
}

export interface Gap {
  reason: string;
}

export interface PayerContact {
  method?: string;
  detail?: string;
}

export interface PolicyRef {
  id?: string | null;
  ref?: string | null;
}

export type Verdict = 'TRUE' | 'FALSE' | 'UNKNOWN';

export type Determination =
  | { kind: 'NotRequired'; policy: PolicyRef; discrepancyLogged: boolean }
  | { kind: 'Required'; policy: PolicyRef; documents: string[]; discrepancyLogged: boolean }
  | { kind: 'Conditional'; policy: PolicyRef; clause: string; effect: 'REQUIRES' | 'EXEMPTS'; evaluated: Verdict; discrepancyLogged: boolean }
  | { kind: 'UnableToDetermine'; gap: Gap; discrepancyLogged: boolean }
  | { kind: 'ManualVerification'; contact: PayerContact; discrepancyLogged: boolean };

export function determineRule(
  policy: PolicyLookupResult,
  eligibilityAuthRequired?: boolean | null,
  policyConditionFailed?: boolean,
): Determination {
  let discrepancyLogged = false;
  const req = policy.found ? policy.requirement : AuthRequirement.UNABLE_TO_DETERMINE;

  if (eligibilityAuthRequired === false && req === AuthRequirement.REQUIRED) {
    discrepancyLogged = true;
  }

  if (!policy.found) {
    return {
      kind: 'UnableToDetermine',
      gap: { reason: 'No applicable prior authorization policy found for this payer and service' },
      discrepancyLogged,
    };
  }

  const policyRef = { id: policy.policyId, ref: policy.policyRef };

  switch (req) {
    case AuthRequirement.NOT_REQUIRED:
      return { kind: 'NotRequired', policy: policyRef, discrepancyLogged };
    case AuthRequirement.REQUIRED:
      return { kind: 'Required', policy: policyRef, documents: policy.requiredDocs, discrepancyLogged };
    case AuthRequirement.CONDITIONAL:
      return {
        kind: 'Conditional',
        policy: policyRef,
        clause: policy.condition || 'Unknown',
        effect: policy.conditionEffect || 'REQUIRES',
        evaluated: policyConditionFailed === undefined ? 'UNKNOWN' : (policyConditionFailed ? 'FALSE' : 'TRUE'),
        discrepancyLogged,
      };
    case AuthRequirement.MANUAL_VERIFICATION:
      return {
        kind: 'ManualVerification',
        contact: { method: 'Phone', detail: policy.manualVerificationContact || 'Unknown' },
        discrepancyLogged,
      };
    case AuthRequirement.UNABLE_TO_DETERMINE:
    default:
      return {
        kind: 'UnableToDetermine',
        gap: { reason: 'Policy found but unable to determine requirement' },
        discrepancyLogged,
      };
  }
}

export interface MergeResult {
  requirement: string;
  reviewStatus: string;
  submissionStatus: string;
  decisionCode: PreauthDecisionCode;
  needsEscalation: boolean;
  discrepancyLogged: boolean;
  overallOutcome: string;
  determination: Determination;
  necessity: NecessityAssessmentResult;
}

export interface NecessityAssessmentResult {
  reviewStatus: string;
  submissionStatus: string;
  decisionCode: PreauthDecisionCode;
  needsEscalation: boolean;
  overallOutcome: string;
}

export function assessNecessity(
  layerSummaries: LayerSummary[],
  missingDocCount: number,
  policyConditionFailed?: boolean,
): NecessityAssessmentResult {
  /*
    Cross-layer resolution is ordered, not a commutative fold: L2 ⊳ L1 ⊳ L3.
    See `rules/domain/precedence.ts` for why severity is monotone while
    precedence only selects which register's citation governs.

    A failed policy condition is entered as a Regulatory finding because the
    `prior_auth_policy` register is the authority on whether authorization is
    required at all — it is not a Medexa house rule.
  */
  const resolution = resolvePrecedence([
    ...layerSummaries.map((l) => ({ layer: l.layer, outcome: l.outcome as RuleLayerOutcome })),
    ...(policyConditionFailed ? [{ layer: RuleLayer.REGULATORY, outcome: RuleLayerOutcome.FAIL }] : []),
  ]);

  const overallOutcome = resolution.overallOutcome;
  /*
    Escalation means "no machine may settle this". Two sources qualify: a layer
    that said so itself, and a precedence conflict — today only a learned rule
    that tried to block (L3 never overrides silently). An ordinary L1 block while
    L2 is quiet is NOT a conflict; the previous resolver classed it as one, which
    routed every routine rule violation to CONFLICTING_INFORMATION and left the
    BLOCKED_RULE_VIOLATION branch below unreachable.
  */
  const anyEscalation =
    layerSummaries.some((l) => l.needsEscalation) || resolution.conflicts.length > 0;

  const hasFail = overallOutcome === RuleLayerOutcome.FAIL;
  const hasWarning = overallOutcome === RuleLayerOutcome.WARNING;
  const docsMissing = missingDocCount > 0;

  if (anyEscalation) {
    return {
      reviewStatus: ReviewStatus.ESCALATED,
      submissionStatus: SubmissionStatus.NOT_READY,
      decisionCode: 'CONFLICTING_INFORMATION',
      needsEscalation: true,
      overallOutcome,
    };
  }

  if (hasFail || policyConditionFailed) {
    return {
      reviewStatus: ReviewStatus.PENDING,
      submissionStatus: SubmissionStatus.NOT_READY,
      decisionCode: docsMissing
        ? 'BLOCKED_MISSING_INFORMATION'
        : 'BLOCKED_RULE_VIOLATION',
      needsEscalation: false,
      overallOutcome,
    };
  }

  if (docsMissing || hasWarning) {
    return {
      reviewStatus: ReviewStatus.PENDING,
      submissionStatus: SubmissionStatus.NOT_READY,
      decisionCode: docsMissing
        ? 'BLOCKED_MISSING_INFORMATION'
        : 'READY_FOR_HUMAN_REVIEW',
      needsEscalation: false,
      overallOutcome,
    };
  }

  /*
    Nothing objected. That makes the request *ready to be reviewed*, which is not
    the same as reviewed: LLD §3.5 `ReviewStatus` is the axis for what the human
    did, and no human has done anything yet. So the review axis stays `Pending`
    — the state the WP-69 SLA clock is measured against — while the submission
    axis reports that the packet itself has no outstanding blockers.

    `canSubmitPacket` still requires a persisted `preauth_review` row, so a
    `Ready` submission status cannot become a send without a human. The SOW's
    "no auto-approval" invariant is enforced there, not by withholding this label.
  */
  return {
    reviewStatus: ReviewStatus.PENDING,
    submissionStatus: SubmissionStatus.READY,
    decisionCode: 'READY_FOR_HUMAN_REVIEW',
    needsEscalation: false,
    overallOutcome,
  };
}

function extractRequirement(d: Determination, n: NecessityAssessmentResult): string {
  let req: string;
  switch (d.kind) {
    case 'NotRequired': req = AuthRequirement.NOT_REQUIRED; break;
    case 'Required': req = AuthRequirement.REQUIRED; break;
    case 'Conditional': req = AuthRequirement.CONDITIONAL; break;
    case 'ManualVerification': req = AuthRequirement.MANUAL_VERIFICATION; break;
    case 'UnableToDetermine':
    default:
      req = AuthRequirement.UNABLE_TO_DETERMINE; break;
  }
  if (n.needsEscalation && req === AuthRequirement.NOT_REQUIRED) {
    return AuthRequirement.MANUAL_VERIFICATION;
  } else if (
    (n.decisionCode === 'BLOCKED_RULE_VIOLATION' || n.decisionCode === 'BLOCKED_MISSING_INFORMATION') &&
    req === AuthRequirement.NOT_REQUIRED
  ) {
    return AuthRequirement.REQUIRED;
  }
  return req;
}

export function mergeAssessment(input: MergeInput): MergeResult {
  const determination = determineRule(
    input.policy,
    input.eligibilityAuthRequired,
    input.policyConditionFailed
  );

  const necessity = assessNecessity(
    input.layerSummaries,
    input.missingDocCount,
    input.policyConditionFailed
  );

  let requirement = extractRequirement(determination, necessity);
  
  let reviewStatus = necessity.reviewStatus;
  let submissionStatus = necessity.submissionStatus;
  let decisionCode = necessity.decisionCode;
  let needsEscalation = necessity.needsEscalation;

  // Determine overrides based on determination kind
  if (determination.kind === 'UnableToDetermine' || determination.kind === 'ManualVerification') {
    reviewStatus = ReviewStatus.ESCALATED;
    submissionStatus = SubmissionStatus.NOT_READY;
    decisionCode = 'RULE_NOT_AVAILABLE';
    needsEscalation = true;
  } else if (determination.kind === 'NotRequired' && !necessity.needsEscalation && decisionCode !== 'BLOCKED_RULE_VIOLATION') {
    decisionCode = 'NOT_REQUIRED';
    if (!necessity.needsEscalation && !input.missingDocCount) {
       /*
         No payer gates this service, so there is no authorization for a reviewer
         to decide on. §3.5 has a value for precisely that — `NotRequired` — and
         it is the one review state that is not "awaiting a human": leaving it
         `Pending` would park a case in the WP-69 SLA queue that no reviewer ever
         needs to touch, which is how a work queue stops being trustworthy.
       */
       reviewStatus = ReviewStatus.NOT_REQUIRED;
       submissionStatus = SubmissionStatus.READY;
    }
  }

  return {
    requirement,
    reviewStatus,
    submissionStatus,
    decisionCode,
    needsEscalation,
    discrepancyLogged: determination.discrepancyLogged,
    overallOutcome: necessity.overallOutcome,
    determination,
    necessity,
  };
}
