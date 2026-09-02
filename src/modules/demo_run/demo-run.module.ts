import { Module, forwardRef } from '@nestjs/common';
import { CommonModule } from '../../common/common.module';
import { PrismaModule } from '../../infrastructure/database/prisma.module';
import { RulesEngineModule } from '../../infrastructure/rules-engine/rules-engine.module';
import { ReconciliationModule } from '../reconciliation/reconciliation.module';
import { DenialsModule } from '../denials/denials.module';
import { PreauthModule } from '../preauth/preauth.module';
import { EncountersModule } from '../encounters/encounters.module';
import { EligibilityAgent } from '../eligibility/services/eligibility-agent';
import { DemoRunController } from './demo-run.controller';
import { DemoRunService } from './demo-run.service';
import { DemoAgentOrchestratorService } from './services/demo-agent-orchestrator.service';
import { DemoAppealLoopService } from './services/demo-appeal-loop.service';
import { DemoCaseBootstrapService } from './services/demo-case-bootstrap.service';
import { DemoCheckInService } from './services/demo-check-in.service';
import { DemoDenialOrchestratorService } from './services/demo-denial-orchestrator.service';
import { DemoEraOrchestratorService } from './services/demo-era-orchestrator.service';
import { DemoRemittanceFactoryService } from './services/demo-remittance-factory.service';

@Module({
  imports: [
    PrismaModule,
    CommonModule,
    RulesEngineModule,
    PreauthModule,
    forwardRef(() => EncountersModule),
    forwardRef(() => ReconciliationModule),
    DenialsModule,
  ],
  controllers: [DemoRunController],
  providers: [
    DemoRunService,
    DemoCaseBootstrapService,
    DemoRemittanceFactoryService,
    DemoEraOrchestratorService,
    DemoAppealLoopService,
    DemoDenialOrchestratorService,
    DemoAgentOrchestratorService,
    DemoCheckInService,
    EligibilityAgent,
  ],
  exports: [
    DemoRunService,
    DemoCheckInService,
    DemoCaseBootstrapService,
    DemoRemittanceFactoryService,
    DemoAppealLoopService,
    EligibilityAgent,
  ],
})
export class DemoRunModule {}
