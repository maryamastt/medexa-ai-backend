import {
  BadRequestException,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { EligibilityPreauthHandoff } from '../../../common/contracts/eligibility-preauth-handoff';
import { AssessmentService } from './assessment.service';

/**
 * Phase 6 — Eligibility → Pre-Auth handoff consumer.
 * Validates typed contract then runs deterministic assess (no LLM).
 */
@Injectable()
export class HandoffService {
  constructor(private readonly assessment: AssessmentService) {}

  async accept(handoff: EligibilityPreauthHandoff, actor = 'eligibility-handoff') {
    if (!handoff.tenantId || !handoff.visitId || !handoff.eligibilityCheckId) {
      throw new BadRequestException('Invalid handoff: tenantId, visitId, eligibilityCheckId required');
    }
    if (handoff.authRequired !== true) {
      return {
        accepted: false,
        reason: 'authRequired is not true — preauth assess skipped',
        handoff,
      };
    }
    if (!handoff.serviceOrderId) {
      throw new UnprocessableEntityException(
        'serviceOrderId required on handoff when authRequired=true (WP-173 order-scoped)',
      );
    }

    const result = await this.assessment.assess({
      tenantId: handoff.tenantId,
      serviceOrderId: handoff.serviceOrderId,
      actor,
    });

    return {
      accepted: true,
      fromEligibilityCheckId: handoff.eligibilityCheckId,
      serviceCode: handoff.serviceCode,
      assessment: {
        decisionCode: result.merge.decisionCode,
        requirement: result.merge.requirement,
        approvalLikelihood: result.score.approvalLikelihood,
        authorizationRequestId: result.dryRun
          ? null
          : result.authorizationRequest?.id ?? null,
      },
      recommendation: result.recommendation,
      event: result.dryRun ? null : result.event,
    };
  }
}
