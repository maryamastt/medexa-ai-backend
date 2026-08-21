import { Injectable } from '@nestjs/common';
import { BaseAgent } from '../../agents/services/base-agent';

@Injectable()
export class ReconciliationAgent extends BaseAgent {
  readonly agentKey = 'reconciliation';

  async run(input: Record<string, unknown>) {
    return { agentKey: this.agentKey, input, stub: true };
  }
}
