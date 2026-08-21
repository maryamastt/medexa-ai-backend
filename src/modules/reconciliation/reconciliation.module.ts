import { Module } from '@nestjs/common';
import { ReconciliationController } from './reconciliation.controller';
import { ReconciliationService } from './reconciliation.service';
import { AppealScoringService } from './services/appeal-scoring.service';
import { ExceptionGateService } from './services/exception-gate.service';
import { LineClassificationService } from './services/line-classification.service';
import { LineMatchingService } from './services/line-matching.service';
import { PaymentPostingService } from './services/payment-posting.service';
import { ReconciliationAgent } from './services/reconciliation-agent';
import { RemittanceIngestService } from './services/remittance-ingest.service';
import { RollupService } from './services/rollup.service';
import { VarianceService } from './services/variance.service';

@Module({
  controllers: [ReconciliationController],
  providers: [
    ReconciliationService,
    ReconciliationAgent,
    RemittanceIngestService,
    LineMatchingService,
    LineClassificationService,
    RollupService,
    ExceptionGateService,
    PaymentPostingService,
    VarianceService,
    AppealScoringService,
  ],
  exports: [
    ReconciliationService,
    ReconciliationAgent,
    RemittanceIngestService,
    LineMatchingService,
    LineClassificationService,
    RollupService,
    ExceptionGateService,
    PaymentPostingService,
    VarianceService,
    AppealScoringService,
  ],
})
export class ReconciliationModule {}
