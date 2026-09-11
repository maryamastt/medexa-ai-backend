import { EligibilityBenefit } from './entities/eligibility-benefit.entity';
import type { EligibilityOperationResult, EligibilityResultDto } from './eligibility.service';
import {
  EligibilityAgentRecommendation,
  EligibilityOutcome,
  EligibilityRuleCitation,
} from './eligibility.types';

export interface PublicEligibilityResult {
  id: string;
  visitId: string;
  department: string;
  caseId: string | null;
  outcome: EligibilityOutcome;
  payerStatedReason: string | null;
  bypass: Record<string, unknown> | null;
  checks: Array<{
    type: string;
    result: string;
    rule: EligibilityRuleCitation | null;
    evidence: string | null;
    failureReason: string | null;
  }>;
  coverageInForce: { from: string | null; to: string | null } | null;
  network: 'IN_NETWORK' | 'OUT_OF_NETWORK' | 'UNKNOWN';
  authRequired: boolean | null;
  referralRequired: boolean | null;
  readinessScore: number;
  scoreFactors: string[];
  recommendation: EligibilityAgentRecommendation | null;
  checkedAt: string;
  source: 'PAYER_REALTIME' | 'CACHED' | 'RULES_ONLY';
  candidates: Array<{ id: string; memberToken: string; label: string }>;
}

export interface OperationStatus {
  operationId: string;
  status: 'SUCCEEDED' | 'PENDING';
  resource: string;
  statusUrl: string;
  submittedAt: string;
}

export function presentEligibilityResult(result: EligibilityResultDto): PublicEligibilityResult {
  const citations = result.checks
    .map((check) => citation(check.rule))
    .filter((item): item is EligibilityRuleCitation => item !== null);
  return {
    id: result.id,
    visitId: result.visitId,
    department: result.department,
    caseId: result.caseId,
    outcome: result.outcome,
    payerStatedReason: result.payerStatedReason,
    bypass: result.bypass ?? null,
    checks: result.checks.map((check) => ({
      type: check.type,
      result: check.result,
      rule: citation(check.rule),
      evidence: Object.keys(check.evidence).length
        ? `Evidence recorded for ${check.type}.`
        : null,
      failureReason: check.failureReason,
    })),
    coverageInForce: result.coverageInForce.from || result.coverageInForce.to
      ? result.coverageInForce
      : null,
    network: publicNetwork(result.network),
    authRequired: result.authRequired,
    referralRequired: result.referralRequired,
    readinessScore: Math.max(0, Math.min(100, result.readinessScore)),
    scoreFactors: result.scoreFactors.map((factor) =>
      `${factor.check}:${factor.result}:${factor.weight}`),
    recommendation: recommendation(result, citations),
    checkedAt: result.completedAt ?? result.requestedAt ?? new Date(0).toISOString(),
    source: publicSource(result.source),
    candidates: result.candidates.map((candidate) => ({
      id: candidate.id,
      memberToken: candidate.id,
      label: candidate.label,
    })),
  };
}

export function presentOperationStatus(
  visitId: string,
  result: EligibilityOperationResult | EligibilityResultDto,
): OperationStatus {
  const resource = `/v1/visits/${encodeURIComponent(visitId)}/eligibility`;
  return {
    operationId: result.operationId ?? result.id,
    status: result.outcome === EligibilityOutcome.PENDING ? 'PENDING' : 'SUCCEEDED',
    resource,
    statusUrl: resource,
    submittedAt: result.requestedAt ?? result.completedAt ?? new Date(0).toISOString(),
  };
}

export function presentBenefit(item: EligibilityBenefit | Record<string, unknown>) {
  if (item instanceof EligibilityBenefit) {
    return {
      category: item.category,
      covered: item.covered,
      copay: money(item.copayAed),
      coinsurancePct: item.coinsurancePct === null ? null : Number(item.coinsurancePct),
      limit: money(item.limitAed),
      remaining: money(item.remainingAed),
      note: item.note,
    };
  }
  return {
    category: String(item['category'] ?? ''),
    covered: item['covered'] === true,
    copay: publicMoney(item['copay']),
    coinsurancePct: numericOrNull(item['coinsurancePct']),
    limit: publicMoney(item['limit']),
    remaining: publicMoney(item['remaining']),
    note: typeof item['note'] === 'string' ? item['note'] : null,
  };
}

function citation(rule: string): EligibilityRuleCitation | null {
  const ruleId = rule.trim();
  return ruleId ? { ruleId, source: 'MEDEXA', text: ruleId } : null;
}

function recommendation(
  result: EligibilityResultDto,
  citations: EligibilityRuleCitation[],
): EligibilityAgentRecommendation | null {
  if (!result.explanation && !result.readinessScore) return null;
  return {
    agentId: 'eligibility',
    action: result.outcome === EligibilityOutcome.ELIGIBLE
      || result.outcome === EligibilityOutcome.BYPASSED
      ? 'PROCEED'
      : result.outcome === EligibilityOutcome.AMBIGUOUS ? 'ESCALATE' : 'HOLD',
    confidence: Math.max(0, Math.min(1, result.confidenceScore)),
    rationale: result.explanation,
    citations,
  };
}

function publicNetwork(value: string): PublicEligibilityResult['network'] {
  if (value === 'IN_NETWORK' || value.toLowerCase().includes('in-network')) return 'IN_NETWORK';
  if (value === 'OUT_OF_NETWORK' || value.toLowerCase().includes('out-of-network')) return 'OUT_OF_NETWORK';
  return 'UNKNOWN';
}

export function publicSource(value: string): PublicEligibilityResult['source'] {
  if (value === 'PAYER_REALTIME') return 'PAYER_REALTIME';
  if (value === 'CACHED') return 'CACHED';
  return 'RULES_ONLY';
}

function money(amount: string | null) {
  return amount === null ? null : { amount, currency: 'AED' as const };
}

function publicMoney(value: unknown) {
  if (typeof value !== 'object' || value === null) return null;
  const amount = (value as Record<string, unknown>)['amount'];
  return typeof amount === 'string' ? { amount, currency: 'AED' as const } : null;
}

function numericOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
