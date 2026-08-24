import { Module } from '@nestjs/common';
import { ClaimSubmissionController } from './claim-submission.controller';
import { ClaimSubmissionService } from './claim-submission.service';
import { SubmissionAgent } from './services/submission-agent';

@Module({
  controllers: [ClaimSubmissionController],
  providers: [ClaimSubmissionService, SubmissionAgent],
  exports: [ClaimSubmissionService, SubmissionAgent],
})
export class ClaimSubmissionModule {}
