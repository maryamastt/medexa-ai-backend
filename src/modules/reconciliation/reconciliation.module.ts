import { Module } from '@nestjs/common';
import { ReconciliationController } from './reconciliation.controller';
import { ReconciliationService } from './reconciliation.service';
import { ReconciliationAgent } from './services/reconciliation-agent';

@Module({
  controllers: [ReconciliationController],
  providers: [ReconciliationService, ReconciliationAgent],
  exports: [ReconciliationService, ReconciliationAgent],
})
export class ReconciliationModule {}
