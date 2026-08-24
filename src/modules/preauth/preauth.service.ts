import { Injectable } from '@nestjs/common';
import { RulesEvaluator } from '../../infrastructure/rules-engine/rules.evaluator';

@Injectable()
export class PreauthService {
  constructor(private readonly evaluator: RulesEvaluator) {}

  status() {
    return {
      module: 'preauth',
      status: 'ready',
      message: 'Layer 1 Group K evaluate; asOf = service date. Claude does not decide.',
    };
  }

  evaluate(input: {
    tenantId?: string | null;
    payer?: string | null;
    facts: Record<string, unknown>;
    serviceDate: string;
    includeAdmission?: boolean;
  }) {
    return this.evaluator.evaluate({
      workflowStep: 'Pre-Authorization',
      tenantId: input.tenantId ?? null,
      payer: input.payer ?? null,
      facts: input.facts,
      asOf: input.serviceDate,
      includeAdmission: input.includeAdmission,
    });
  }
}
