import { assertValidCondition, ConditionError } from './conditions';
import { validateNoConflicts } from './conflicts';
import type { RulesCatalog } from './catalog';
import { newRuleId } from './catalog';
import { RULE_SOURCES, RULE_STATUS, type DivergenceResolutionRow, type ExecutableRule } from './types';

export class PromotionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PromotionError';
  }
}

export class NotRulesEngineChange extends PromotionError {
  constructor(message: string) {
    super(message);
    this.name = 'NotRulesEngineChange';
  }
}

export class DraftInvalid extends PromotionError {
  constructor(message: string) {
    super(message);
    this.name = 'DraftInvalid';
  }
}

export interface LearnedRuleDraft {
  code: string;
  workflowStep: string;
  scope: string;
  condition: string;
  handling: string;
  payer?: string | null;
  effectiveFrom?: string | null;
}

export interface PromotionResult {
  rule: ExecutableRule;
  created: boolean;
}

export function promoteDivergenceResolution(
  catalog: RulesCatalog,
  resolution: DivergenceResolutionRow,
  draft: LearnedRuleDraft,
  actor = 'wp106-learning-loop',
): PromotionResult {
  if (resolution.createdRuleId) {
    const existing = catalog.getRule(resolution.createdRuleId);
    if (!existing) throw new PromotionError('created rule missing');
    return { rule: existing, created: false };
  }
  const category = catalog.getCategory(resolution.categoryKey);
  if (!category?.rulesEngineChange) {
    throw new NotRulesEngineChange(
      `category '${resolution.categoryKey}' is not flagged rules_engine_change; resolution ${resolution.id} cannot mint a rule`,
    );
  }
  try {
    assertValidCondition(draft.condition);
  } catch (err) {
    const name = err instanceof Error ? err.name : 'Error';
    const message = err instanceof Error ? err.message : String(err);
    throw new DraftInvalid(`proposed condition is unusable: ${name}: ${message}`);
  }
  if (catalog.findRuleByCode(resolution.tenantId, draft.code)) {
    throw new DraftInvalid(`rule code '${draft.code}' already exists for this tenant`);
  }
  const divergence = catalog.getDivergence(resolution.divergenceId);
  if (!divergence) throw new DraftInvalid('divergence not found');

  const rule: ExecutableRule = {
    id: newRuleId(),
    tenantId: resolution.tenantId,
    code: draft.code,
    kind: 'rule',
    source: RULE_SOURCES.LEARNED,
    payer: draft.payer ?? divergence.payer,
    workflowStep: draft.workflowStep,
    scope: draft.scope,
    condition: draft.condition,
    handling: draft.handling,
    provenance: `WP-106 learned rule. divergence=${divergence.id} resolution=${resolution.id} category=${resolution.categoryKey} agent=${divergence.agent}`,
    status: RULE_STATUS.UNDER_REVIEW,
    addedFrom: divergence.id,
    effectiveFrom: draft.effectiveFrom ?? null,
    effectiveTo: null,
    deletedAt: null,
    createdBy: actor,
    updatedBy: actor,
  };
  validateNoConflicts(rule, catalog.snapshot().executable);
  catalog.saveRule(rule);
  catalog.saveResolution({
    ...resolution,
    createdRuleId: rule.id,
    rulesEngineChange: true,
  });
  return { rule, created: true };
}

export function activateLearnedRule(catalog: RulesCatalog, ruleId: string, actor: string): ExecutableRule {
  const locked = catalog.getRule(ruleId);
  if (!locked) throw new PromotionError('rule not found');
  if (locked.status === RULE_STATUS.ACTIVE) return locked;
  if (locked.status !== RULE_STATUS.UNDER_REVIEW) {
    throw new PromotionError(
      `rule ${locked.code} is '${locked.status}', not '${RULE_STATUS.UNDER_REVIEW}'; only rules under review activate`,
    );
  }
  const next = { ...locked, status: RULE_STATUS.ACTIVE, updatedBy: actor };
  validateNoConflicts(next, catalog.snapshot().executable);
  return catalog.saveRule(next);
}

export function assertConditionOrThrow(condition: string): void {
  try {
    assertValidCondition(condition);
  } catch (err) {
    if (err instanceof ConditionError) throw err;
    throw err;
  }
}
