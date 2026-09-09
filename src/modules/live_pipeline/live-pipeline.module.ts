import { Module } from '@nestjs/common';
import { CommonModule } from '../../common/common.module';
import { RulesEngineModule } from '../../infrastructure/rules-engine/rules-engine.module';
import { PrismaModule } from '../../infrastructure/database/prisma.module';
import { DemoRunModule } from '../demo_run/demo-run.module';
import { PreauthModule } from '../preauth/preauth.module';
import { ClaimSubmissionModule } from '../claim-submission/claim-submission.module';
import { ReconciliationModule } from '../reconciliation/reconciliation.module';
import { DenialsModule } from '../denials/denials.module';
import { LivePipelineController } from './live-pipeline.controller';
import { LivePipelineOrchestratorService } from './live-pipeline-orchestrator.service';
import { LivePipelineReadinessService } from './live-pipeline-readiness.service';
import { LivePipelineRunStore } from './live-pipeline-run.store';

@Module({
  imports: [
    CommonModule,
    PrismaModule,
    RulesEngineModule,
    DemoRunModule,
    PreauthModule,
    ClaimSubmissionModule,
    ReconciliationModule,
    DenialsModule,
  ],
  controllers: [LivePipelineController],
  providers: [
    LivePipelineRunStore,
    LivePipelineOrchestratorService,
    LivePipelineReadinessService,
  ],
})
export class LivePipelineModule {}
