import { Injectable, Logger } from '@nestjs/common';
import {
  CaseSubmissionStatus,
  ClaimSubmissionStatus,
  Prisma,
  ResubmissionStatus,
} from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { DocumentState } from '../../rules/constants/rule-enums';
import { isDemoRunEnabled, mergeDemoRunState, parseDemoRunState } from '../demo-run.constants';

@Injectable()
export class DemoAppealLoopService {
  private readonly logger = new Logger(DemoAppealLoopService.name);

  constructor(private readonly prisma: PrismaService) {}

  /** Explicit bridge for WP-78 claim resubmit loop — not automatic on appeal PENDING. */
  async prepareClaimResubmit(caseId: string, tenantId: string): Promise<void> {
    if (!isDemoRunEnabled()) return;

    const kase = await this.prisma.case.findFirst({ where: { id: caseId, tenantId } });
    if (!kase || !parseDemoRunState(kase.overrideReason)) return;

    const state = parseDemoRunState(kase.overrideReason)!;
    await this.prisma.case.update({
      where: { id: caseId },
      data: {
        workflowStep: 'Claim Submission',
        submissionStatus: CaseSubmissionStatus.Rejected,
        overrideReason: mergeDemoRunState(kase.overrideReason, {
          eraIteration: state.eraIteration + 1,
        }) as Prisma.InputJsonValue,
        agentExplanation:
          'Prepared for WP-78 claim resubmit — next ERA uses the following remittance knob set.',
        updatedBy: 'demo_run',
      },
    });

    // ponytail: demo-only — flip Acknowledged → Rejected so WP-78 resubmit path accepts the claim.
    await this.prisma.claimSubmission.updateMany({
      where: {
        caseId,
        tenantId,
        status: ClaimSubmissionStatus.Acknowledged,
      },
      data: { status: ClaimSubmissionStatus.Rejected, updatedBy: 'demo_run' },
    });

    // ponytail: WP-78 resubmit gate checks latest resubmission, not only claimSubmission.status
    await this.prisma.resubmission.updateMany({
      where: {
        tenantId,
        claimSubmission: { caseId, tenantId },
        status: ResubmissionStatus.Acknowledged,
      },
      data: { status: ResubmissionStatus.Rejected, updatedBy: 'demo_run' },
    });

    this.logger.log(`Reopened Claim Room for demo case ${caseId} (eraIteration=${state.eraIteration + 1})`);
  }

  async satisfyClinicalDocs(caseId: string, tenantId: string): Promise<void> {
    if (!isDemoRunEnabled()) return;

    const kase = await this.prisma.case.findFirst({
      where: { id: caseId, tenantId },
      include: { serviceLines: true },
    });
    if (!kase) return;

    await this.prisma.$transaction(async (tx) => {
      const authIds = new Set(
        kase.serviceLines
          .map((l) => l.priorAuthorizationId)
          .filter((id): id is string => Boolean(id)),
      );

      if (kase.visitId) {
        const orders = await tx.serviceOrder.findMany({
          where: { visitId: kase.visitId, tenantId },
          select: { id: true },
        });
        if (orders.length) {
          const authRows = await tx.authorizationRequest.findMany({
            where: {
              tenantId,
              serviceOrderId: { in: orders.map((o) => o.id) },
            },
            select: { id: true },
          });
          for (const row of authRows) authIds.add(row.id);
        }
      }

      if (authIds.size) {
        await tx.documentRequirement.updateMany({
          where: { authorizationRequestId: { in: [...authIds] } },
          data: { state: DocumentState.PROVIDED, updatedBy: 'demo_run' },
        });
      }

      await tx.serviceLine.updateMany({
        where: { caseId, tenantId },
        data: { docReady: true, updatedBy: 'demo_run' },
      });

      await tx.serviceOrder.updateMany({
        where: { visitId: kase.visitId ?? undefined, tenantId },
        data: { releaseState: 'RELEASED', updatedBy: 'demo_run' },
      });
    });
  }
}
