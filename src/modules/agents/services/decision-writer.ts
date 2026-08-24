import { Injectable } from '@nestjs/common';

/** Persists AgentDecision records — wire to Aurora later. */
@Injectable()
export class DecisionWriter {
  async write(_decision: Record<string, unknown>) {
    return { stub: true };
  }
}
