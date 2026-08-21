import { Injectable } from '@nestjs/common';
import { DecisionOutcome } from '../../common/enums';

export interface RuleEvaluationInput {
  ruleSetKey: string;
  facts: Record<string, unknown>;
}

export interface RuleEvaluationResult {
  outcome: DecisionOutcome;
  matchedRuleIds: string[];
  reasons: string[];
  /** Deterministic rules decide; Claude only explains / drafts afterwards. */
  deterministic: true;
}

/**
 * Deterministic rules engine stub.
 * Architecture principle: rules decide; Claude explains & drafts.
 */
@Injectable()
export class RulesEvaluator {
  evaluate(input: RuleEvaluationInput): RuleEvaluationResult {
    return {
      outcome: DecisionOutcome.UNKNOWN,
      matchedRuleIds: [],
      reasons: [`Rules engine stub — no rules loaded for ${input.ruleSetKey}`],
      deterministic: true,
    };
  }
}
