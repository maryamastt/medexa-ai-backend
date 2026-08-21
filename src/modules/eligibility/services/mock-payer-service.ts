import { Injectable } from '@nestjs/common';

/** Replaceable payer adapter stub (no real DHPO / eClaimLink calls). */
@Injectable()
export class MockPayerService {
  async checkMembership(_payload: Record<string, unknown>) {
    return { active: null as boolean | null, stub: true };
  }
}
