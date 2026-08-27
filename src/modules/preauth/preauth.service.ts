import { Injectable, Optional } from '@nestjs/common';
import {
  EligibilityDownstreamHandoffService,
  type EligibilityDownstreamHandoffInput,
  type EligibilityDownstreamHandoffResult,
} from '../eligibility/services/eligibility-downstream-handoff.service';

/**
 * Pre-Auth module entrypoints.
 *
 * AuthorizationRequest creation for Eligibility (auth-required ELIGIBLE) is
 * owned by EligibilityDownstreamHandoffService to keep a single idempotent
 * Visit→PreAuth boundary. This service remains the PreAuth module façade.
 */
@Injectable()
export class PreauthService {
  constructor(
    @Optional()
    private readonly eligibilityHandoff?: EligibilityDownstreamHandoffService,
  ) {}

  status() {
    return {
      module: 'preauth',
      status: 'active',
      message:
        'Eligibility auth-required handoff creates AuthorizationRequest via EligibilityDownstreamHandoffService.',
    };
  }

  /** Delegate Eligibility-driven PreAuth ensure to the canonical handoff. */
  async ensureFromEligibility(
    input: EligibilityDownstreamHandoffInput,
  ): Promise<EligibilityDownstreamHandoffResult> {
    if (!this.eligibilityHandoff) {
      return {
        visitId: input.visitId,
        eligibilityCheckId: input.eligibilityCheckId,
        eligibilityState: input.outcome,
        route: 'BLOCKED',
        reused: false,
        reason: 'EligibilityDownstreamHandoffService unavailable',
      };
    }
    return this.eligibilityHandoff.execute({ ...input, authRequired: true });
  }
}
