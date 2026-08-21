import { Injectable } from '@nestjs/common';
import { BaseAgent } from './base-agent';

@Injectable()
export class AgentRunner {
  async run(agent: BaseAgent, input: Record<string, unknown>) {
    return agent.run(input);
  }
}
