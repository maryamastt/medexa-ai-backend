import { Module } from '@nestjs/common';
import { CommonModule } from '../../common/common.module';
import { DenialsModule } from '../denials/denials.module';
import {
  RemittancesController,
  CaseReconciliationController,
  VariancesController,
  ExceptionsController,
  ReconciliationOpsController,
} from './controllers';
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
import { ReversalNettingService } from './services/reversal-netting.service';
import { CrossEraMatcherService } from './services/cross-era-matcher.service';
import { RemittanceAdjustmentLedgerService } from './services/remittance-adjustment-ledger.service';
import { OverpaymentCaseService } from './services/overpayment-case.service';
import { PlbAllocationService } from './services/plb-allocation.service';
import { CrossEraSuggestionService } from './services/cross-era-suggestion.service';
import { ReconStateService } from './services/recon-state.service';
import { ReconVarianceManagerService } from './services/recon-variance-manager.service';
import { ReconWorklistService } from './services/recon-worklist.service';
import { ReconExecutionService } from './services/recon-execution.service';
import { ReconExceptionResolutionService } from './services/recon-exception-resolution.service';
import { ReconReviewService } from './services/recon-review.service';

@Module({
  imports: [CommonModule, DenialsModule],
  controllers: [
    RemittancesController,
    CaseReconciliationController,
    VariancesController,
    ExceptionsController,
    ReconciliationOpsController,
  ],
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
    ReversalNettingService,
    CrossEraMatcherService,
    RemittanceAdjustmentLedgerService,
    OverpaymentCaseService,
    PlbAllocationService,
    CrossEraSuggestionService,
    ReconStateService,
    ReconVarianceManagerService,
    ReconWorklistService,
    ReconExecutionService,
    ReconExceptionResolutionService,
    ReconReviewService,
  ],
  exports: [
    ReconciliationService,
    ReconciliationAgent,
    GraduationService,
    ReconStateService,
    ReconVarianceManagerService,
    ReconWorklistService,
    ReconExecutionService,
    ReconExceptionResolutionService,
    ReconReviewService,
  ],
})
export class ReconciliationModule {}
