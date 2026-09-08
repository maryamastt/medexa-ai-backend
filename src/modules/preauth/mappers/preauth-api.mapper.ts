import type { AgentRecommendation, RuleCitation } from '../../../common/contracts/api-objects';
import type { OperationStatus } from '../../../common/contracts/api-objects';
import { serializeAuthorizationRequest } from '../serializers/authorization-request.serializer';
import type { StageRecord } from '../domain/stage-trace';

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

export function mapDetailResponse(auth: AuthRow) {
  const layers = auth.medicalNecessity?.layers ?? [];
  return {
    id: auth.id,
    orderId: auth.serviceOrderId,
    requirement: auth.requirement,
    reviewStatus: auth.reviewStatus,
    submissionStatus: auth.submissionStatus,
    payerDecision: auth.payerDecision,
    approvalLikelihood: auth.approvalLikelihood,
    topFactors: auth.topFactors ?? [],
    missingDocuments: (auth.missingDocuments as string[]) ?? [],
    citations: layers.map((l) => ({
      layer: l.layer,
      outcome: l.outcome,
      reason: l.reason,
      rule_id: l.ruleId ?? null,
    })),
    fhirClaimResponseId: auth.fhirClaimresponseId,
    releaseState: auth.serviceOrder?.releaseState ?? 'Blocked',
  };
}

export function mapQueueResponse(items: Array<Record<string, unknown>>) {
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
  return { items: mapped, count: mapped.length };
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
