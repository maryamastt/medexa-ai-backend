import { Injectable } from '@nestjs/common';
import { BaseAgent } from '../../agents/services/base-agent';

@Injectable()
export class PreauthAgent extends BaseAgent {
  readonly agentKey = 'preauth';

  async run(input: Record<string, unknown>) {
    return { agentKey: this.agentKey, input, stub: true };
  }
}
