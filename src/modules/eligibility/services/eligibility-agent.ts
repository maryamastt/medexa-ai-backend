import { Injectable } from '@nestjs/common';
import { BaseAgent } from '../../agents/services/base-agent';
import { RulesEvaluator } from '../../../infrastructure/rules-engine/rules.evaluator';

/** Eligibility agent — Group K decides; Bedrock explains later. asOf = service date. */
@Injectable()
export class EligibilityAgent extends BaseAgent {
  readonly agentKey = 'eligibility';

  constructor(private readonly rules: RulesEvaluator) {
    super();
  }

  async run(input: Record<string, unknown>) {
    const asOf = input.serviceDate ?? input.dateOfService ?? input.registeredOn ?? input.asOf;
    const evaluation = await this.rules.evaluate({
      workflowStep: 'Eligibility',
      ruleSetKey: 'eligibility.v1',
      tenantId: (input.tenantId as string | undefined) ?? null,
      payer: (input.payer as string | undefined) ?? null,
      facts: input,
      asOf: typeof asOf === 'string' || asOf instanceof Date ? asOf : undefined,
    });
    return { agentKey: this.agentKey, evaluation, deterministic: true as const };
  }
}
