import { Injectable } from '@nestjs/common';

@Injectable()
export class EligibilityRules {
  evaluateFacts(_facts: Record<string, unknown>) {
    return { covered: null as boolean | null, stub: true };
  }
}
