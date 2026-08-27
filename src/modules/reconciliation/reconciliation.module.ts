import { Module } from '@nestjs/common';
import { CommonModule } from '../../common/common.module';
import { QueueModule } from '../../infrastructure/queue/queue.module';
import { DenialsModule } from '../denials/denials.module';
import { ReconciliationController } from './reconciliation.controller';
import { ReconciliationRepository } from './reconciliation.repository';
import { ReconciliationService } from './reconciliation.service';
import { AppealScoringService } from './services/appeal-scoring.service';
import { ExceptionGateService } from './services/exception-gate.service';
import { GraduationService } from './services/graduation.service';
import { LineClassificationService } from './services/line-classification.service';
import { LineMatchingService } from './services/line-matching.service';
import { PaymentPostingService } from './services/payment-posting.service';
import { ReconciliationAgent } from './services/reconciliation-agent';
import { RemittanceIngestService } from './services/remittance-ingest.service';
import { RollupService } from './services/rollup.service';
import { VarianceService } from './services/variance.service';

import { RemittanceQueueConsumer } from './services/remittance-queue.consumer';

@Module({
  imports: [CommonModule, QueueModule, DenialsModule],
  controllers: [ReconciliationController],
  providers: [
    ReconciliationService,
    ReconciliationRepository,
    ReconciliationAgent,
    GraduationService,
    RemittanceIngestService,
    LineMatchingService,
    LineClassificationService,
    RollupService,
    ExceptionGateService,
    PaymentPostingService,
    VarianceService,
    AppealScoringService,
    RemittanceQueueConsumer,
  ],
  exports: [ReconciliationService, ReconciliationAgent, GraduationService],
})
export class ReconciliationModule {}
