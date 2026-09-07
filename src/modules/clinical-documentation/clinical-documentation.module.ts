import { Module, forwardRef } from '@nestjs/common';
import { CommonModule } from '../../common/common.module';
import { InfrastructureModule } from '../../infrastructure/infrastructure.module';
import { RcmPipelineModule } from '../rcm-pipeline/rcm-pipeline.module';
import { ServiceOrdersModule } from '../service-orders/service-orders.module';
import { DocumentationQueryController } from './documentation-query.controller';
import { ConsultationNoteController } from './consultation-note.controller';
import { ConsultationNoteService } from './consultation-note.service';
import { ConsultationNoteCompletenessService } from './services/consultation-note-completeness.service';
import { ConsultationNoteContentHashService } from './services/consultation-note-content-hash.service';
import { ConsultationNoteDraftMapperService } from './services/consultation-note-draft-mapper.service';
import { ConsultationNoteSectionCryptoService } from './services/consultation-note-section-crypto.service';
import { ConsultationNoteSignatureReadinessService } from './services/consultation-note-signature-readiness.service';
import { ConsultationNoteSigningService } from './services/consultation-note-signing.service';
import { DocumentationQueryBlockerService } from './services/documentation-query-blocker.service';
import { DocumentationQueryService } from './services/documentation-query.service';
import { SigningClinicianLicenceService } from './services/signing-clinician-licence.service';

@Module({
  imports: [
    InfrastructureModule,
    CommonModule,
    ServiceOrdersModule,
    forwardRef(() => RcmPipelineModule),
  ],
  controllers: [ConsultationNoteController, DocumentationQueryController],
  providers: [
    ConsultationNoteService,
    ConsultationNoteCompletenessService,
    ConsultationNoteContentHashService,
    ConsultationNoteDraftMapperService,
    ConsultationNoteSectionCryptoService,
    ConsultationNoteSignatureReadinessService,
    ConsultationNoteSigningService,
    DocumentationQueryBlockerService,
    DocumentationQueryService,
    SigningClinicianLicenceService,
  ],
  exports: [
    ConsultationNoteService,
    ConsultationNoteCompletenessService,
    ConsultationNoteSigningService,
    DocumentationQueryBlockerService,
    DocumentationQueryService,
  ],
})
export class ClinicalDocumentationModule {}
