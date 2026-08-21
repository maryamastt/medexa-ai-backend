import { Injectable } from '@nestjs/common';
import { BaseAgent } from '../../agents/services/base-agent';
import { RulesEvaluator } from '../../../infrastructure/rules-engine/rules.evaluator';

/** Eligibility agent stub — deterministic rules first; Bedrock for explain later. */
@Injectable()
export class EligibilityAgent extends BaseAgent {
  readonly agentKey = 'eligibility';

  constructor(private readonly rules: RulesEvaluator) {
    super();
  }

  async run(input: Record<string, unknown>) {
    const evaluation = this.rules.evaluate({
      ruleSetKey: 'eligibility.v1',
      facts: input,
    });
    return { agentKey: this.agentKey, evaluation, stub: true };
  }
}
