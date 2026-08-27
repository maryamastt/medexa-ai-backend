import { Injectable, Optional } from '@nestjs/common';
import {
  EligibilityDownstreamHandoffService,
  type EligibilityDownstreamHandoffInput,
  type EligibilityDownstreamHandoffResult,
} from '../eligibility/services/eligibility-downstream-handoff.service';
import { PreauthAgent } from './services/preauth-agent';

/**
 * Pre-Auth module façade.
 *
 * Eligibility does not create clinical ServiceOrders / AuthorizationRequests.
 * This method only discovers whether a genuine PreAuth already exists for the
 * current EligibilityCheck context (via handoff discovery).
 */
@Injectable()
export class PreauthService {
  constructor(
    private readonly agent: PreauthAgent,
    @Optional()
    private readonly eligibilityHandoff?: EligibilityDownstreamHandoffService,
  ) {}

  status() {
    return {
      module: 'preauth',
      status: 'active',
      message:
        'PreAuth records are owned by clinical workflows. Eligibility discovers existing AuthorizationRequests only; it never manufactures ServiceOrders.',
    };
  }

  /** Layer-1 rules evaluate (deterministic). Claude never decides. */
  evaluate(input: {
    tenantId?: string | null;
    payer?: string;
    facts: Record<string, unknown>;
    serviceDate: string;
    includeAdmission?: boolean;
  }) {
    return this.agent.run({
      ...input.facts,
      tenantId: input.tenantId ?? undefined,
      payer: input.payer,
      serviceDate: input.serviceDate,
      includeAdmission: input.includeAdmission === true,
    });
  }

  /**
   * Discover/validate existing PreAuth for an Eligibility context.
   * Returns PREAUTH + DEFERRED when ServiceOrder/AuthorizationRequest
   * prerequisites are missing or unprovable for the current check.
   */
  async ensureFromEligibility(
    input: EligibilityDownstreamHandoffInput,
  ): Promise<EligibilityDownstreamHandoffResult> {
    if (!this.eligibilityHandoff) {
      return {
        visitId: input.visitId,
        eligibilityCheckId: input.eligibilityCheckId,
        eligibilityState: input.outcome,
        route: 'PREAUTH',
        status: 'DEFERRED',
        reused: false,
        reason: 'MISSING_SERVICE_ORDER',
      };
    }
    return this.eligibilityHandoff.execute({ ...input, authRequired: true });
  }
}
