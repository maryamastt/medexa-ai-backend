import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ReconciliationService } from '../../reconciliation/reconciliation.service';
import { DEMO_RECONCILIATION_EXECUTION_CONTEXT } from '../../reconciliation/reconciliation-execution-context';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  isDemoRunEnabled,
  mergeDemoRunState,
  parseDemoRunState,
} from '../demo-run.constants';
import { findDemoProfileByKey } from '../profiles/demo-patient-profiles';
import { DemoRemittanceFactoryService } from './demo-remittance-factory.service';
import type { DemoRemittanceKnobs } from '../profiles/demo-patient-profiles';

@Injectable()
export class DemoEraOrchestratorService {
  private readonly logger = new Logger(DemoEraOrchestratorService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly factory: DemoRemittanceFactoryService,
    private readonly reconciliation: ReconciliationService,
  ) {}

  async onClaimAcknowledged(caseId: string, tenantId?: string): Promise<void> {
    if (!isDemoRunEnabled() || !tenantId) return;

    const kase = await this.prisma.case.findFirst({
      where: { id: caseId, tenantId },
    });
    if (!kase) return;

    const state = parseDemoRunState(kase.overrideReason);
    if (!state?.profileKey) return;

    const profile = findDemoProfileByKey(state.profileKey);
    if (!profile) return;

    const knobIndex = Math.min(state.eraIteration, profile.remittanceKnobSets.length - 1);
    const knobs = profile.remittanceKnobSets[knobIndex];
    await this.ingestWithKnobs(caseId, tenantId, knobs, false);
  }

  async simulateEra(
    caseId: string,
    tenantId: string,
    knobs: DemoRemittanceKnobs,
    advanceIteration = false,
  ) {
    return this.ingestWithKnobs(caseId, tenantId, knobs, advanceIteration);
  }

  private async ingestWithKnobs(
    caseId: string,
    tenantId: string,
    knobs: DemoRemittanceKnobs,
    advanceIteration: boolean,
  ) {
    const dto = await this.factory.buildFromClaim(caseId, tenantId, knobs);
    const result = await this.reconciliation.ingestRemittance(
      dto,
      tenantId,
      DEMO_RECONCILIATION_EXECUTION_CONTEXT,
    );

    if (advanceIteration) {
      const kase = await this.prisma.case.findFirstOrThrow({ where: { id: caseId, tenantId } });
      const state = parseDemoRunState(kase.overrideReason);
      if (state) {
        await this.prisma.case.update({
          where: { id: caseId },
          data: {
            overrideReason: mergeDemoRunState(kase.overrideReason, {
              eraIteration: state.eraIteration + 1,
              lastRemittanceKnobIndex: state.eraIteration,
            }) as Prisma.InputJsonValue,
          },
        });
      }
    }

    this.logger.log(
      `Demo ERA ingested for case ${caseId}: decision=${result.decision ?? result.status}`,
    );
    return result;
  }
}
