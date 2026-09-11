import { Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/prisma/prisma.service';
import { AssessmentService } from './assessment.service';
import { ShadowGraduationService } from './shadow-graduation.service';

/**
 * Phase 4: Maturity - Shadow-mode replay harness.
 * Re-runs historical cases through the latest rule-engine/AI to measure regressions or improvements
 * and logs them via the ShadowGraduationService.
 */
@Injectable()
export class ShadowReplayService {
  private readonly logger = new Logger(ShadowReplayService.name);

  constructor(
    @Optional() private readonly prisma: PrismaService | undefined,
    private readonly assessment: AssessmentService,
    private readonly shadowGraduation: ShadowGraduationService,
  ) {}

  /**
   * Replays assessments for cases that have a historical human decision.
   * Useful for validating engine accuracy after a major rule or prompt update.
   */
  async replayHistoricalCases(tenantId: string, limit = 50) {
    if (!this.prisma?.enabled) {
      this.logger.warn('Prisma not enabled, cannot replay cases');
      return { success: false, reason: 'Database disabled' };
    }

    // Find auth requests that already have a human decision recorded in a shadow comparison
    // We will re-run the assessment and update the shadow graduation metrics.
    const historicalComparisons = await this.prisma.db.shadowComparison.findMany({
      where: { tenantId },
      orderBy: { detectedAt: 'desc' },
      take: limit,
      distinct: ['caseId'], // Get the latest for each case
    });

    if (historicalComparisons.length === 0) {
      return { success: true, replayed: 0, divergenceDelta: 0 };
    }

    let priorDivergences = 0;
    let newDivergences = 0;
    let replayed = 0;

    for (const comp of historicalComparisons) {
      if (!comp.caseId) continue;
      
      try {
        const authReq = await this.prisma.db.authorizationRequest.findFirst({
          where: { tenantId, id: comp.caseId, deletedAt: null },
        });

        if (!authReq) continue;

        if (comp.isDivergence) priorDivergences++;

        // Re-assess in dryRun mode to avoid side effects
        const result = await this.assessment.assess({
          tenantId,
          serviceOrderId: authReq.serviceOrderId ?? comp.caseId,
          actor: 'shadow-replay-bot',
          dryRun: true,
        });

        // The assessment result provides the new agent decision
        // In a real system, we might need the payer info from context, but we can fall back to the authReq payer
        const payer = 'UNKNOWN';

        const record = await this.shadowGraduation.recordFromAssessment({
          tenantId,
          caseId: comp.caseId,
          payer,
          requirement: result.merge.requirement,
          humanDecision: comp.humanDecision,
          procedureCode: result.procedureCode ?? null,
        });

        if (record?.isDivergence) {
          newDivergences++;
        }
        replayed++;
      } catch (err) {
        this.logger.error(`Failed to replay case ${comp.caseId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const delta = newDivergences - priorDivergences;

    return {
      success: true,
      replayed,
      priorDivergences,
      newDivergences,
      divergenceDelta: delta, // Negative means improvement
    };
  }
}
