import { Module } from '@nestjs/common';
import { CommonModule } from '../../common/common.module';
import { FhirModule } from '../../fhir/fhir.module';
import {
  ClaimSubmissionController,
  ClaimSubmissionStatusController,
} from './claim-submission.controller';
import { ClaimSubmissionService } from './claim-submission.service';
import { SubmissionAgent } from './services/submission-agent';
import { ClaimAssemblyService } from './services/claim-assembly.service';
import { BrvrScrubService } from './services/brvr-scrub.service';
import { ScrubResultSerializer } from './serializers/scrub-result.serializer';
import { ClaimSubmissionXmlService } from './services/claim-submission-xml.service';
import { ClaimSigningService } from './services/claim-signing.service';
import { ClaimPipelineService } from './services/claim-pipeline.service';

@Module({
  imports: [FhirModule, CommonModule],
  controllers: [ClaimSubmissionController, ClaimSubmissionStatusController],
  providers: [
    ClaimSubmissionService,
    ClaimAssemblyService,
    BrvrScrubService,
    ClaimSubmissionXmlService,
    ClaimSigningService,
    ClaimPipelineService,
    ScrubResultSerializer,
    SubmissionAgent,
  ],
  exports: [
    ClaimSubmissionService,
    ClaimAssemblyService,
    BrvrScrubService,
    ClaimSubmissionXmlService,
    ClaimSigningService,
    ClaimPipelineService,
    SubmissionAgent,
  ],
})
export class ClaimSubmissionModule {}
