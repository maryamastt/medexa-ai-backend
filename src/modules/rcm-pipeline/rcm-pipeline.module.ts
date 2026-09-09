import { Module, forwardRef } from '@nestjs/common';
import { CommonModule } from '../../common/common.module';
import { InfrastructureModule } from '../../infrastructure/infrastructure.module';
import { ClinicalDocumentationModule } from '../clinical-documentation/clinical-documentation.module';
import { RcmPipelineHandoffController } from './rcm-pipeline-handoff.controller';
import { RcmPipelineHandoffService } from './rcm-pipeline-handoff.service';
import { RcmPipelineDispatchService } from './services/rcm-pipeline-dispatch.service';

@Module({
  imports: [InfrastructureModule, CommonModule, forwardRef(() => ClinicalDocumentationModule)],
  controllers: [RcmPipelineHandoffController],
  providers: [RcmPipelineHandoffService, RcmPipelineDispatchService],
  exports: [RcmPipelineHandoffService],
})
export class RcmPipelineModule {}
