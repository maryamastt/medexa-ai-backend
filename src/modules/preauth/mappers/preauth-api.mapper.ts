import type { AgentRecommendation, RuleCitation } from '../../../common/contracts/api-objects';
import type { OperationStatus } from '../../../common/contracts/api-objects';
import { serializeAuthorizationRequest } from '../serializers/authorization-request.serializer';
import type { StageRecord } from '../domain/stage-trace';
import { derivePreAuthStatus } from '../constants/preauth-enums';

type AuthRow = ReturnType<typeof serializeAuthorizationRequest>;

/** Map deterministic decision codes to FE PreauthRecommendation vocabulary. */
export function mapPreauthRecommendation(
  decisionCode: string,
  agentRec?: AgentRecommendation,
): string {
  switch (decisionCode) {
    case 'NOT_REQUIRED':
      return 'NotRequired';
    case 'READY_FOR_HUMAN_REVIEW':
      return agentRec?.action === 'REQUEST_INFO' ? 'Partial' : 'Ready';
    case 'BLOCKED_MISSING_INFORMATION':
      return 'MissingInfo';
    case 'BLOCKED_RULE_VIOLATION':
      return 'Blocked';
    case 'ESCALATION_REQUIRED':
    case 'CONFLICTING_INFORMATION':
    case 'RULE_NOT_AVAILABLE':
      return 'Escalate';
    default:
      return 'Partial';
  }
}

export function mapCitations(citations: RuleCitation[]) {
  return citations.map((c) => ({
    source: c.source,
    code: c.code ?? '',
    outcome: c.outcome ?? '',
    text: c.text ?? '',
    layer: c.source,
    ruleId: c.ruleId,
    rulesetVersion: c.rulesetVersion,
  }));
}

export function mapAssessResult(input: {
  operationId: string;
  serviceOrderId: string;
  authorizationRequest: Parameters<typeof serializeAuthorizationRequest>[0];
  merge: {
    decisionCode: string;
    requirement: string;
    reviewStatus: string;
    submissionStatus: string;
    overallOutcome?: string;
  };
  policy: {
    policyRef?: string | null;
    found: boolean;
  };
  score: {
    approvalLikelihood: number;
    topFactors?: unknown[];
  };
  recommendation: AgentRecommendation;
  payerCode?: string | null;
  serviceCode?: string;
  narrative?: { text: string; unavailable: boolean; modelInvocationId?: string | null };
  /**
   * Per-stage execution trace (`domain/stage-trace.ts`).
   *
   * Optional so every existing caller and test keeps compiling, and so an
   * operation recorded before this existed still reads back cleanly — a missing
   * trace means "not instrumented", which is a different thing from an empty
   * one and should stay distinguishable.
   */
  trace?: StageRecord[];
}) {
  const auth = serializeAuthorizationRequest(input.authorizationRequest);
  const missingDocuments = (auth.missingDocuments as string[]) ?? [];
  return {
    id: auth.id,
    orderId: input.serviceOrderId,
    correlationId: input.operationId,
    operationId: input.operationId,
    requirement: auth.requirement,
    recommendation: mapPreauthRecommendation(
      input.merge.decisionCode,
      input.recommendation,
    ),
    reviewStatus: auth.reviewStatus,
    submissionStatus: auth.submissionStatus,
    releaseState: auth.serviceOrder?.releaseState ?? 'Blocked',
    approvalLikelihood: auth.approvalLikelihood,
    readinessScore: input.score.approvalLikelihood,
    topFactors: input.score.topFactors ?? auth.topFactors ?? [],
    missingDocuments,
    ruleOutcome: input.merge.overallOutcome ?? input.merge.decisionCode,
    citations: mapCitations(input.recommendation.citations ?? []),
    narrative: input.narrative ?? {
      text: auth.necessityNarrative ?? '',
      unavailable: !auth.necessityNarrative,
    },
    policyRef: input.policy.policyRef ?? null,
    step1Reason: input.policy.found
      ? 'PriorAuthPolicy matched for payer and service code'
      : 'No active PriorAuthPolicy row',
    payerCode: input.payerCode ?? null,
    serviceCode: input.serviceCode ?? auth.serviceOrder?.code ?? '',
    // Spread rather than always-present, so an uninstrumented call produces the
    // exact object it produced before this field existed.
    ...(input.trace ? { trace: input.trace } : {}),
  };
}

/**
 * The §5.6 `AuthorizationRequest` representation — what the reviewer acts on.
 *
 * ── What this used to omit ─────────────────────────────────────────────────
 * The previous projection returned nine fields. The specification's schema has
 * eighteen, and the omissions were the load-bearing ones: `status`, the
 * `ruleLayers` breakdown, `necessityNarrative`, `narrativeUnavailable`,
 * `recommendation`, `sla`, `authorizationNumber`, `validity`, `audit` — and
 * `version`, without which a client cannot perform the §3.7 read-then-If-Match
 * cycle at all.
 *
 * Every one of those was already loaded and then discarded here. That matters
 * against HLD §8's first console principle — "no recommendation is presented
 * without its plain-language explanation, a specifically named rule, the 0–100
 * risk/readiness score, and … the missing documents or the factors weighing
 * against" — because a reviewer reading this endpoint got the verdict and the
 * score with neither the narrative nor the rule that produced them. §5.6 makes
 * the same point about its own example: the value is "not 'denied, 38%', but
 * which authority objected, in what rule text".
 *
 * The three layers are reported separately rather than flattened into one
 * citation list, because WP-63–65 keep them distinct precisely so "a reviewer
 * sees which authority objected" — a regulatory failure and a house-rule
 * failure are not interchangeable, and a flat list cannot say which is which.
 */
export function mapDetailResponse(
  auth: AuthRow,
  /**
   * §4.8 `SlaState`, computed by the caller.
   *
   * Passed in rather than derived here because the clock depends on the
   * per-payer window (LLD §12.G, WP-69) and on "now", neither of which a pure
   * projection should reach for. Null where the current state owes no reviewer a
   * decision — a `NotRequired` order is not late.
   */
  sla?: {
    deadlineAt: string;
    minutesRemaining: number;
    nearBreach: boolean;
    breached: boolean;
  } | null,
) {
  const layers = auth.medicalNecessity?.layers ?? [];
  const factors = ((auth.topFactors as unknown[]) ?? []).slice(0, 3);
  const status = derivePreAuthStatus({
    requirement: auth.requirement,
    reviewStatus: auth.reviewStatus,
    payerDecision: auth.payerDecision,
  });

  return {
    id: auth.id,
    orderId: auth.serviceOrderId,

    /*
      §4.10 `PreAuthStatus`. Derived at the edge from the three stored axes and
      never persisted — persisting it would reintroduce the status collapse from
      the other direction. The axes are returned alongside it, unblended, so a
      client that needs to know *who* decided what still can.
    */
    status,

    requirement: auth.requirement,
    reviewStatus: auth.reviewStatus,
    submissionStatus: auth.submissionStatus,
    payerDecision: auth.payerDecision,
    apiReviewStatus: auth.apiReviewStatus,
    apiSubmissionStatus: auth.apiSubmissionStatus,
    apiPayerDecision: auth.apiPayerDecision,

    /** §5.6 `ruleLayers` — one entry per layer, each with its fired rules. */
    ruleLayers: buildRuleLayers(layers),

    necessityNarrative: auth.necessityNarrative || null,
    /*
      §5.6: "True when the AI layer could not be reached." Reported explicitly
      rather than inferred from an empty narrative, because the two are different
      facts: a Bedrock outage degrades the explanation while the rule layers
      still decide (LLD §7.1), and a reviewer needs to know a missing narrative
      is an outage rather than an agent with nothing to say.
    */
    narrativeUnavailable: !auth.necessityNarrative,

    approvalLikelihood: auth.approvalLikelihood,
    /** §5.6: "The ranked drivers — at most three." */
    topFactors: factors,

    /*
      §5.6 `missingDocuments` is `DocumentRequirement[]` — "Named documents, not
      a count — a reviewer must know exactly what to obtain". The child rows
      carry state and the citing rule, so they are the source; the flat snapshot
      on the request is the fallback for assessments written before them.
    */
    missingDocuments: buildMissingDocuments(auth),

    /** §4.8 `AgentRecommendation` — evidence travels with the verdict. */
    recommendation: {
      decision: auth.requirement,
      status,
      confidence: auth.approvalLikelihood,
      explanation: auth.necessityNarrative || null,
      topFactors: factors,
      rulesApplied: layers.map((l) => ({
        ruleId: l.ruleId ?? null,
        layer: l.layer,
        outcome: l.outcome,
        text: l.reason,
      })),
    },

    /** §4.8 `SlaState`, or null where no clock applies to the current state. */
    sla: sla ?? null,

    authorizationNumber: auth.serviceOrder?.authorizationNumber ?? null,
    validity: auth.expiresAt ? { end: auth.expiresAt } : null,

    fhirClaimResponseId: auth.fhirClaimresponseId,
    releaseState: auth.serviceOrder?.releaseState ?? 'Blocked',

    /*
      Retained under its old name as well as inside `ruleLayers`. The frontend
      renders `citations`; removing it would break the reasoning panel in order
      to fix a field that was merely incomplete. The alias costs one array and
      lets the client migrate on its own schedule.
    */
    citations: layers.map((l) => ({
      layer: l.layer,
      outcome: l.outcome,
      reason: l.reason,
      rule_id: l.ruleId ?? null,
    })),

    /** §4.8 `AuditStamp`. `version` is the source of the ETag (§3.7). */
    version: auth.version ?? null,
    audit: auth.audit,
  };
}

/** Group flat rule-layer rows into the §5.6 `RuleLayerResult[]` shape. */
function buildRuleLayers(
  layers: Array<{
    layer: string;
    outcome: string;
    reason: string;
    ruleId?: string | null;
  }>,
) {
  const byLayer = new Map<string, typeof layers>();
  for (const row of layers) {
    const bucket = byLayer.get(row.layer) ?? [];
    bucket.push(row);
    byLayer.set(row.layer, bucket);
  }

  return [...byLayer.entries()].map(([layer, rows]) => ({
    layer,
    /*
      Worst-wins within a layer. That mirrors `combineOutcomes`, the correct
      algebra *inside* a layer where every rule has equal standing — and is
      deliberately not the cross-layer precedence lattice, which selects an
      authority rather than an outcome (see `rules/domain/precedence.ts`).
    */
    outcome: rows.some((r) => r.outcome === 'Fail')
      ? 'Fail'
      : rows.some((r) => r.outcome === 'Warning')
        ? 'Warning'
        : 'Pass',
    rules: rows.map((r) => ({
      ruleId: r.ruleId ?? null,
      outcome: r.outcome,
      text: r.reason,
    })),
  }));
}

/** §5.6 `DocumentRequirement[]` — named, with state and the rule that requires it. */
function buildMissingDocuments(auth: AuthRow) {
  const docs = auth.documents ?? [];
  if (docs.length > 0) {
    return docs
      .filter((d) => d.state !== 'Provided' && d.state !== 'PROVIDED')
      .map((d) => ({
        kind: d.kind,
        name: d.label,
        state: d.state,
        requiredBy: d.requiredBy ?? null,
      }));
  }
  return ((auth.missingDocuments as string[]) ?? []).map((label) => ({
    kind: 'Other',
    name: label,
    state: 'Missing',
    requiredBy: null,
  }));
}

export function mapQueueResponse(
  items: Array<Record<string, unknown>>,
  /**
   * §3.4 page state. Optional so the shape stays additive for callers that
   * predate pagination; when absent the response reports a single complete page,
   * which is what those callers were already receiving.
   */
  page?: { nextCursor: string | null; hasMore: boolean },
) {
  const mapped = items.map((item) => ({
    orderId: item.orderId,
    authorizationRequestId: item.authorizationRequestId ?? '',
    patientLabel: item.patientLabel ?? null,
    serviceCode: item.serviceCode,
    serviceLabel: item.serviceLabel ?? item.serviceCode,
    payerCode: item.payerCode ?? null,
    requirement: item.requirement,
    recommendation: item.recommendation ?? null,
    reviewStatus: item.reviewStatus,
    submissionStatus: item.submissionStatus,
    payerDecision: item.payerDecision ?? 'Pending',
    releaseState: item.releaseState,
    approvalLikelihood: item.approvalLikelihood ?? null,
    missingDocuments: item.missingDocuments ?? [],
    updatedAt: item.updatedAt ?? null,
    slaStartedAt: item.slaStartedAt ?? null,
    slaDueAt: item.slaDueAt ?? null,
    slaBreached: item.slaBreached ?? false,
    nearSlaBreach: item.nearSlaBreach ?? false,
    slaMinutesRemaining: item.slaMinutesRemaining ?? null,
  }));
  /*
    §3.4 names the paging fields `data`, `nextCursor` and `hasMore`, and says
    clients "page until hasMore is false rather than until an empty page".
    `items` and `count` are kept alongside `data` because the frontend's queue
    view reads them today; they are the same array, so the two spellings cannot
    disagree.
  */
  return {
    data: mapped,
    items: mapped,
    count: mapped.length,
    nextCursor: page?.nextCursor ?? null,
    hasMore: page?.hasMore ?? false,
  };
}

export function mapAssessAcceptedBody(input: {
  operation: OperationStatus;
  assessPayload: Record<string, unknown>;
}) {
  return {
    operationId: input.operation.operationId,
    status: input.operation.phase,
    operation: input.operation,
    ...input.assessPayload,
  };
}

export function mapOperationPoll(input: {
  operation: OperationStatus;
  result?: Record<string, unknown>;
  error?: { message: string; code?: string };
}) {
  return {
    operationId: input.operation.operationId,
    status: input.operation.phase === 'SUCCEEDED' ? 'SUCCEEDED' : input.operation.phase,
    phase: input.operation.phase,
    operation: input.operation,
    ...(input.result ? { result: input.result } : {}),
    ...(input.error ? { error: input.error } : {}),
  };
}
