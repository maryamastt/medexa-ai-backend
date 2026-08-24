import { Module } from '@nestjs/common';
import { CanonicalFhirService } from './services/canonical-fhir.service';
import { AuditEventWriter } from './services/audit-event.writer';

/**
 * Group D — Canonical FHIR (WP-32/33/35/37/39/40/41).
 * Clean boundary from Group H adapters; ClaimSubmission imports this module.
 */
@Module({
  providers: [CanonicalFhirService, AuditEventWriter],
  exports: [CanonicalFhirService, AuditEventWriter],
})
export class FhirModule {}
