import { Module } from '@nestjs/common';
import { PrismaModule } from '../../infrastructure/prisma/prisma.module';
import { DenialsModule } from '../denials/denials.module';
import { ReconciliationController } from './reconciliation.controller';
import { ReconciliationService } from './reconciliation.service';
import { ReconciliationAgent } from './services/reconciliation-agent';

@Module({
  imports: [PrismaModule, DenialsModule],
  controllers: [ReconciliationController],
  providers: [ReconciliationService, ReconciliationAgent],
  exports: [ReconciliationService, ReconciliationAgent],
})
export class ReconciliationModule {}
