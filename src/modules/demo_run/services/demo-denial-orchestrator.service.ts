import { Injectable, NotFoundException } from '@nestjs/common';
import { AppealsAgent } from '../../denials/services/appeals-agent';
import { DenialsService } from '../../denials/denials.service';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { isDemoRunEnabled } from '../demo-run.constants';
import { upsertAgentDecision } from './agent-decision-recorder';

/**
 * Demo-only HTTP bridges for denial/appeal steps that have no production routes yet.
 * Does not patch agent outcomes — invokes real DenialsService / AppealsAgent.
 */
@Injectable()
export class DemoDenialOrchestratorService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly denials: DenialsService,
    private readonly appealsAgent: AppealsAgent,
  ) {}

  assertEnabled(): void {
    if (!isDemoRunEnabled()) {
      throw new NotFoundException('DEMO_RUN_ENABLED is not active');
    }
  }

  async denialContextForCase(caseId: string, tenantId: string) {
    const denial = await this.prisma.denialCase.findFirst({
      where: { tenantId, caseId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      include: {
        appeals: { orderBy: { createdAt: 'asc' } },
        payer: true,
      },
    });
    if (!denial) return null;

    const variance = await this.prisma.variance.findFirst({
      where: { tenantId, appealId: denial.appeals[0]?.id ?? undefined },
      orderBy: { createdAt: 'desc' },
    });

    return {
      denialCaseId: denial.id,
      claimId: denial.claimId,
      status: denial.status,
      denialCode: denial.denialCodeId,
      amountAed: Number(denial.amountAed.toString()),
      appealDraft: denial.appeals[0]?.appealDraft ?? null,
      appealStatus: denial.appeals[0]?.status ?? null,
      appealSubmittedAt: denial.appeals[0]?.submittedAt?.toISOString() ?? null,
      varianceId: variance?.id ?? null,
      varianceStatus: variance?.status ?? null,
    };
  }

  async createFromVariance(varianceId: string, tenantId: string) {
    this.assertEnabled();
    const denial = await this.denials.createDenialFromVariance(varianceId, tenantId);
    if (denial.tenantId !== tenantId) {
      throw new NotFoundException(`Variance ${varianceId} not found`);
    }
    return this.denials.serializeDenial(denial);
  }

  async runAppealPipeline(denialCaseId: string, tenantId: string) {
    this.assertEnabled();
    const existing = await this.requireDenial(denialCaseId, tenantId);
    const appeal = await this.appealsAgent.runPipeline(denialCaseId);
    const denial = await this.denials.getById(denialCaseId);

    if (existing.caseId) {
      try {
        await upsertAgentDecision(this.prisma, {
          seed: `demo-denials:${existing.caseId}:${denialCaseId}`,
          tenantId,
          caseId: existing.caseId,
          agent: 'appeals',
          decision: appeal.status ?? 'DRAFT',
          explanation: `Denial appeal drafted for reason code ${existing.denialCodeId}. Urgency: ${appeal.urgencyScore ?? 70}, Winnability: ${appeal.winnabilityScore ?? 55}.`,
          ruleCited: existing.denialCodeId,
          readinessScore: appeal.winnabilityScore ? Number(appeal.winnabilityScore) : 80,
          inputsRef: {
            denialCaseId,
            appealId: appeal.id,
            status: appeal.status,
            appealDraft: appeal.appealDraft,
          },
        });

        await this.prisma.case.update({
          where: { id: existing.caseId },
          data: {
            workflowStep: 'Denial Recovery',
            agentDecision: 'APPEAL_DRAFTED',
            paymentStatus: 'Denied',
            agentExplanation: 'Denial Agent evaluated remittance and drafted clinical appeal.',
            updatedBy: 'demo_run',
          },
        });
      } catch {
        // non-blocking
      }
    }

    return {
      appealId: appeal.id,
      status: appeal.status,
      appealDraft: appeal.appealDraft,
      denial: this.denials.serializeDenial(denial),
    };
  }

  async submitAppealMock(denialCaseId: string, tenantId: string) {
    this.assertEnabled();
    await this.requireDenial(denialCaseId, tenantId);
    const submission = await this.appealsAgent.submitAppealForCase(denialCaseId);
    return {
      ...submission,
      note: 'Mock payer channel only — no ACK. Simulate payer decision via POST /denials/:id/resolve.',
    };
  }

  private async requireDenial(denialCaseId: string, tenantId: string) {
    const row = await this.prisma.denialCase.findFirst({
      where: { id: denialCaseId, tenantId, deletedAt: null },
    });
    if (!row) throw new NotFoundException(`DenialCase ${denialCaseId} not found`);
    return row;
  }
}
