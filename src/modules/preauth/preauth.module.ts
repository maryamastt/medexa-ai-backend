import { CommonModule } from '../../common/common.module';
import { Module } from '@nestjs/common';
import { AgentsModule } from '../agents/agents.module';
import { CacheModule } from '../../infrastructure/cache/cache.module';
import { OrchestrationModule } from '../../infrastructure/orchestration/orchestration.module';
import { QueueModule } from '../../infrastructure/queue/queue.module';
import { RulesEngineModule } from '../../infrastructure/rules-engine/rules-engine.module';
import { PrismaModule } from '../../infrastructure/prisma/prisma.module';
import { StorageModule } from '../../infrastructure/storage/storage.module';
import { DeidentificationModule } from '../../infrastructure/deidentification/deidentification.module';
import { PreauthController } from './preauth.controller';
import { OrdersAuthorizationController } from './orders-authorization.controller';
import { PreauthService } from './preauth.service';
import { AgentRunService } from './services/agent-run.service';
import { AssessmentService } from './services/assessment.service';
import { CitationPersistenceService } from './services/citation-persistence.service';
import { ClinicalContextTool } from './services/clinical-context.tool';
import { ClinicalFactsService } from './services/clinical-facts.service';
import { DecisionService } from './services/decision.service';
import { DocumentGapService } from './services/document-gap.service';
import { FhirPacketService } from './services/fhir-packet.service';
import { HandoffService } from './services/handoff.service';
import { MedicalNecessityService } from './services/medical-necessity.service';
import { NarrativeCriticService } from './services/narrative-critic.service';
import { NarrativeDraftService } from './services/narrative-draft.service';
import { NarrativeSemanticCache } from './services/narrative-semantic-cache.service';
import { CalibrationService } from './services/calibration.service';
import { OutboxPublisher } from './services/outbox-publisher.service';
import { PlaybookRetrievalService } from './services/playbook-retrieval.service';
import { PolicyLookupService } from './services/policy-lookup.service';
import { PreauthActivityWorker } from './services/preauth-activity.worker';
import { PreauthReviewService } from './services/preauth-review.service';
import { PreauthAgent } from './services/preauth-agent';
import { PriorRequestXmlService } from './services/prior-request-xml.service';
import { RegulatoryLayerService } from './services/regulatory-layer.service';
import { ReleaseGateService } from './services/release-gate.service';
import { ShadowGraduationService } from './services/shadow-graduation.service';
import { ShadowReplayService } from './services/shadow-replay.service';
import { SubmissionService } from './services/submission.service';
import { OperationRegistryService } from './services/operation-registry.service';
import { PreauthOperationService } from './services/preauth-operation.service';
import { AssessmentHistoryService } from './services/assessment-history.service';
import { ClaimResponseDraftService } from './services/claim-response-draft.service';
import { DocumentAttachService } from './services/document-attach.service';
import { PreauthMetricsService } from './services/preauth-metrics.service';
import { ReviewSlaWorker } from './services/review-sla.worker';
import { ETagInterceptor } from './interceptors/etag.interceptor';
import { IdempotencyInterceptor } from './interceptors/idempotency.interceptor';

/**
 * Pre-Auth domain module — WP-173 / API §5.6.
 * Functional core in domain/; Nest services = imperative shell / SFN activities.
 */
@Module({
  imports: [
    CommonModule,
    PrismaModule,
    RulesEngineModule,
    AgentsModule,
    StorageModule,
    CacheModule,
    OrchestrationModule,
    QueueModule,
    DeidentificationModule,
  ],
  // OrdersAuthorizationController is the API-Spec §5.6 surface; PreauthController
  // keeps the legacy /preauth/* paths as a deprecated alias. Both delegate to
  // PreauthService, so there is one implementation behind two addresses.
  controllers: [PreauthController, OrdersAuthorizationController],
  providers: [
    PreauthService,
    PreauthAgent,
    PreauthActivityWorker,
    PreauthReviewService,
    ClinicalFactsService,
    ClinicalContextTool,
    PolicyLookupService,
    RegulatoryLayerService,
    MedicalNecessityService,
    DocumentGapService,
    CitationPersistenceService,
    ReleaseGateService,
    AssessmentService,
    PlaybookRetrievalService,
    NarrativeSemanticCache,
    NarrativeCriticService,
    NarrativeDraftService,
    AgentRunService,
    FhirPacketService,
    PriorRequestXmlService,
    SubmissionService,
    DecisionService,
    HandoffService,
    ShadowGraduationService,
    ShadowReplayService,
    OutboxPublisher,
    CalibrationService,
    IdempotencyInterceptor,
    ETagInterceptor,
    PreauthOperationService,
    OperationRegistryService,
    AssessmentHistoryService,
    ClaimResponseDraftService,
    DocumentAttachService,
    PreauthMetricsService,
    ReviewSlaWorker,
  ],
  exports: [
    PreauthService,
    PreauthAgent,
    PreauthActivityWorker,
    PreauthReviewService,
    AssessmentService,
    HandoffService,
    OutboxPublisher,
    CalibrationService,
    MedicalNecessityService,
  ],
})
export class PreauthModule {}
