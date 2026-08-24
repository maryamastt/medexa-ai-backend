import { Injectable } from '@nestjs/common';
import { BaseAgent } from '../../agents/services/base-agent';
import { RulesEvaluator } from '../../../infrastructure/rules-engine/rules.evaluator';

/** Pre-Auth Layer 1 — rules decide; Claude never decides. asOf = service date. */
@Injectable()
export class PreauthAgent extends BaseAgent {
  readonly agentKey = 'preauth';

  constructor(private readonly rules: RulesEvaluator) {
    super();
  }

  async run(input: Record<string, unknown>) {
    const asOf = input.serviceDate ?? input.dateOfService ?? input.asOf;
    const evaluation = this.rules.evaluate({
      workflowStep: 'Pre-Authorization',
      ruleSetKey: 'preauth.v1',
      tenantId: (input.tenantId as string | undefined) ?? null,
      payer: (input.payer as string | undefined) ?? null,
      facts: input,
      asOf: typeof asOf === 'string' || asOf instanceof Date ? asOf : undefined,
      includeAdmission: input.includeAdmission === true,
    });
    return { agentKey: this.agentKey, evaluation, deterministic: true as const };
  }
}
