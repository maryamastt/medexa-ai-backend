import { Module, forwardRef } from '@nestjs/common';
import { CommonModule } from '../../common/common.module';
import { PrismaModule } from '../../infrastructure/database/prisma.module';
import { ReconciliationModule } from '../reconciliation/reconciliation.module';
import { DemoRunController } from './demo-run.controller';
import { DemoRunService } from './demo-run.service';
import { DemoAppealLoopService } from './services/demo-appeal-loop.service';
import { DemoCaseBootstrapService } from './services/demo-case-bootstrap.service';
import { DemoEraOrchestratorService } from './services/demo-era-orchestrator.service';
import { DemoRemittanceFactoryService } from './services/demo-remittance-factory.service';

@Module({
  imports: [PrismaModule, CommonModule, forwardRef(() => ReconciliationModule)],
  controllers: [DemoRunController],
  providers: [
    DemoRunService,
    DemoCaseBootstrapService,
    DemoRemittanceFactoryService,
    DemoEraOrchestratorService,
    DemoAppealLoopService,
  ],
  exports: [DemoRunService],
})
export class DemoRunModule {}
