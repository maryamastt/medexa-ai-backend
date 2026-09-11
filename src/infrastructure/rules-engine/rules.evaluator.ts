import { Inject, Injectable, Optional } from '@nestjs/common';
import { DecisionOutcome } from '../../common/enums';
import { RULES_CATALOG, type RulesCatalog } from './catalog';
import { evaluateRules, type GroupKEvaluation } from './evaluation';
import {
  LAYER_OUTCOME,
  normalizeWorkflowStep,
  toDateOnly,
  workflowStepFromRuleSetKey,
} from './types';
import type { RuleContext } from './selectors';
import { RulesPrismaSync } from './prisma-sync';

export interface RuleEvaluationInput {
  ruleSetKey?: string;
  workflowStep?: string;
  tenantId?: string | null;
  payer?: string | null;
  facts: Record<string, unknown>;
  asOf?: Date | string;
  includeAdmission?: boolean;
  brvrTransaction?: string;
}

export interface RuleEvaluationResult {
  outcome: DecisionOutcome;
  layerOutcome: string;
  asOf: string;
  matchedRuleIds: string[];
  reasons: string[];
  evaluation: GroupKEvaluation;
  /** Deterministic rules decide; Claude only explains / drafts afterwards. */
  deterministic: true;
}

function decisionFromLayer(outcome: string, escalate: boolean): DecisionOutcome {
  if (outcome === LAYER_OUTCOME.FAIL) return DecisionOutcome.DENIED;
  if (escalate || outcome === LAYER_OUTCOME.WARNING) return DecisionOutcome.REVIEW;
  if (outcome === LAYER_OUTCOME.PASS) return DecisionOutcome.APPROVED;
  return DecisionOutcome.UNKNOWN;
}

function resolveStep(input: RuleEvaluationInput): string {
  const fromField = normalizeWorkflowStep(input.workflowStep);
  if (fromField) return fromField;
  if (input.ruleSetKey) return workflowStepFromRuleSetKey(input.ruleSetKey);
  return 'Pre-Authorization';
}

function resolveAsOf(input: RuleEvaluationInput): Date | string {
  if (input.asOf) return input.asOf;
  const facts = input.facts;
  const fromFacts = facts.serviceDate ?? facts.dateOfService ?? facts.registeredOn ?? facts.asOf;
  if (typeof fromFacts === 'string' || fromFacts instanceof Date) return fromFacts;
  return new Date();
}

@Injectable()
export class RulesEvaluator {
  constructor(
    @Inject(RULES_CATALOG) private readonly catalog: RulesCatalog,
    @Optional() private readonly sync?: RulesPrismaSync,
  ) {}

  async evaluate(input: RuleEvaluationInput): Promise<RuleEvaluationResult> {
    const context: RuleContext = {
      workflowStep: resolveStep(input),
      tenantId: input.tenantId ?? null,
      payer: (input.payer as string | undefined) ?? (input.facts.payer as string | undefined) ?? null,
      facts: input.facts,
    };
    if (context.tenantId) {
      await this.sync?.ensureTenantHydrated(context.tenantId);
    }
    const evaluation = evaluateRules(this.catalog.snapshot(context.tenantId), context, {
      asOf: resolveAsOf(input),
      includeAdmission: input.includeAdmission,
      brvrTransaction: input.brvrTransaction,
    });
    const escalate = evaluation.layers.some((l) => l.escalate);
    const matchedRuleIds = evaluation.layers.flatMap((l) =>
      l.citations.map((c) => c.ruleId).filter((id): id is string => Boolean(id)),
    );
    const reasons = evaluation.layers.flatMap((l) => l.citations.map((c) => `${c.code}: ${c.text}`));
    return {
      outcome: decisionFromLayer(evaluation.outcome, escalate),
      layerOutcome: evaluation.outcome,
      asOf: toDateOnly(evaluation.asOf),
      matchedRuleIds,
      reasons,
      evaluation,
      deterministic: true,
    };
  }
}
