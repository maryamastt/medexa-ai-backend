import { Module } from '@nestjs/common';
import { DenialsModule } from '../denials/denials.module';
import { ReconciliationController } from './reconciliation.controller';
import { ReconciliationService } from './reconciliation.service';
import { ReconciliationAgent } from './services/reconciliation-agent';
import { AppealScoringService } from './services/appeal-scoring.service';
import { ExceptionGateService } from './services/exception-gate.service';
import { LineClassificationService } from './services/line-classification.service';
import { LineMatchingService } from './services/line-matching.service';
import { PaymentPostingService } from './services/payment-posting.service';
import { RemittanceIngestService } from './services/remittance-ingest.service';
import { RollupService } from './services/rollup.service';
import { VarianceService } from './services/variance.service';

@Module({
  imports: [DenialsModule],
  controllers: [ReconciliationController],
  providers: [
    ReconciliationService,
    ReconciliationAgent,
    AppealScoringService,
    ExceptionGateService,
    LineClassificationService,
    LineMatchingService,
    PaymentPostingService,
    RemittanceIngestService,
    RollupService,
    VarianceService,
  ],
  exports: [ReconciliationService, ReconciliationAgent],
})
export class ReconciliationModule {}
