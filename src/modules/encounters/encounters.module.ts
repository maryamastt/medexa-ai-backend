import { Module } from '@nestjs/common';
import { CommonModule } from '../../common/common.module';
import { CacheModule } from '../../infrastructure/cache/cache.module';
import { EncountersController } from './encounters.controller';
import { EncountersService } from './encounters.service';
import {
  FhirStructuralValidator,
  StubFhirStructuralValidator,
} from './ports/fhir-structural.validator';
import {
  StubTerminologyValidator,
  TerminologyValidator,
} from './ports/terminology.validator';
import { EncounterIdempotencyStore } from './services/idempotency.store';

@Module({
  imports: [CommonModule, CacheModule],
  controllers: [EncountersController],
  providers: [
    EncountersService,
    EncounterIdempotencyStore,
    { provide: FhirStructuralValidator, useClass: StubFhirStructuralValidator },
    { provide: TerminologyValidator, useClass: StubTerminologyValidator },
  ],
  exports: [EncountersService],
})
export class EncountersModule {}
