import { Injectable } from '@nestjs/common';
import { BaseAgent } from '../../agents/services/base-agent';

@Injectable()
export class SubmissionAgent extends BaseAgent {
  readonly agentKey = 'claim_submission';

  async run(input: Record<string, unknown>) {
    return { agentKey: this.agentKey, input, stub: true };
  }
}
