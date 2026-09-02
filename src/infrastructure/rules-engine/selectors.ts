import { RULE_STATUS, type ExecutableRule, type Scoreable } from './types';

export interface RuleContext {
  workflowStep: string;
  tenantId?: string | null;
  payer?: string | null;
  facts?: Record<string, unknown>;
}

export function contextFacts(context: RuleContext): Record<string, unknown> {
  return {
    ...(context.facts ?? {}),
    payer: context.payer ?? null,
    workflow_step: context.workflowStep,
  };
}

/** WP-105: tenant set + payer set + non-blank condition, 0–3. */
export function specificity(rule: Scoreable): number {
  let score = 0;
  if (rule.tenantId != null) score += 1;
  if (rule.payer) score += 1;
  if (rule.condition.trim()) score += 1;
  return score;
}

function globalOrMatch(field: string | null | undefined, value: string | null | undefined): boolean {
  return field == null || field === value;
}

export function selectCandidateRules(
  rules: readonly ExecutableRule[],
  context: RuleContext,
): ExecutableRule[] {
  return rules.filter(
    (rule) =>
      rule.kind === 'rule' &&
      rule.workflowStep === context.workflowStep &&
      rule.status === RULE_STATUS.ACTIVE &&
      rule.deletedAt == null &&
      globalOrMatch(rule.tenantId, context.tenantId ?? null) &&
      globalOrMatch(rule.payer, context.payer ?? null),
  );
}

export function selectCandidateAdmissionRules(
  rules: readonly ExecutableRule[],
  context: RuleContext,
): ExecutableRule[] {
  if (!context.payer) return [];
  return rules.filter(
    (rule) =>
      rule.kind === 'admission' &&
      rule.status === RULE_STATUS.ACTIVE &&
      globalOrMatch(rule.tenantId, context.tenantId ?? null) &&
      rule.payer === context.payer,
  );
}
