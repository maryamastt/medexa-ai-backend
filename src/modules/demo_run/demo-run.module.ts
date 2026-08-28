import { Module, forwardRef } from '@nestjs/common';
import { CommonModule } from '../../common/common.module';
import { PrismaModule } from '../../infrastructure/database/prisma.module';
import { ReconciliationModule } from '../reconciliation/reconciliation.module';
import { DenialsModule } from '../denials/denials.module';
import { DemoRunController } from './demo-run.controller';
import { DemoRunService } from './demo-run.service';
import { DemoAppealLoopService } from './services/demo-appeal-loop.service';
import { DemoCaseBootstrapService } from './services/demo-case-bootstrap.service';
import { DemoDenialOrchestratorService } from './services/demo-denial-orchestrator.service';
import { DemoEraOrchestratorService } from './services/demo-era-orchestrator.service';
import { DemoRemittanceFactoryService } from './services/demo-remittance-factory.service';

@Module({
  imports: [PrismaModule, CommonModule, forwardRef(() => ReconciliationModule), DenialsModule],
  controllers: [DemoRunController],
  providers: [
    DemoRunService,
    DemoCaseBootstrapService,
    DemoRemittanceFactoryService,
    DemoEraOrchestratorService,
    DemoAppealLoopService,
    DemoDenialOrchestratorService,
  ],
  exports: [DemoRunService],
})
export class DemoRunModule {}
