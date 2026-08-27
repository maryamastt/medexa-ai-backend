import { Module } from '@nestjs/common';
import { CanonicalFhirService } from './services/canonical-fhir.service';
import { AuditEventWriter } from './services/audit-event.writer';
import { FhirR4ValidationService } from './services/fhir-r4-validation.service';
import { QuarantineService } from './services/quarantine.service';
import { TerminologyMappingService } from './services/terminology-mapping.service';

/**
 * Group D — Canonical FHIR (WP-32/33/35/37/39/40/41).
 * Clean boundary from Group H adapters; ClaimSubmission imports this module.
 */
@Module({
  providers: [CanonicalFhirService, AuditEventWriter, FhirR4ValidationService, QuarantineService, TerminologyMappingService],
  exports: [CanonicalFhirService, AuditEventWriter, FhirR4ValidationService, QuarantineService, TerminologyMappingService],
})
export class FhirModule {}
