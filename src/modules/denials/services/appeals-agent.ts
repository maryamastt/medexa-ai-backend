import { Injectable } from '@nestjs/common';
import { BaseAgent } from '../../agents/services/base-agent';

@Injectable()
export class AppealsAgent extends BaseAgent {
  readonly agentKey = 'denials_appeals';

  async run(input: Record<string, unknown>) {
    return { agentKey: this.agentKey, input, stub: true };
  }
}
