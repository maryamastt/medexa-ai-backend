import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CommonModule } from '../../common/common.module';
import { CacheModule } from '../../infrastructure/cache/cache.module';
import { EncountersController } from './encounters.controller';
import { EncountersService } from './encounters.service';
import { EligibilityModule } from '../eligibility/eligibility.module';
import { Facility } from './entities/facility.entity';
import { Patient } from './entities/patient.entity';
import { Payer } from './entities/payer.entity';
import { Coverage } from './entities/coverage.entity';
import { Visit } from './entities/visit.entity';
import { CheckInReadController } from './check-in-read.controller';
import { CheckInReadService } from './check-in-read.service';
import { VisitService } from './visit.service';
import { VisitsController } from './visits.controller';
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
  imports: [
    CommonModule,
    CacheModule,
    TypeOrmModule.forFeature([Facility, Patient, Payer, Coverage, Visit]),
    EligibilityModule,
  ],
  controllers: [EncountersController, VisitsController, CheckInReadController],
  providers: [
    EncountersService,
    VisitService,
    CheckInReadService,
    EncounterIdempotencyStore,
    { provide: FhirStructuralValidator, useClass: StubFhirStructuralValidator },
    { provide: TerminologyValidator, useClass: StubTerminologyValidator },
  ],
  exports: [EncountersService, VisitService, CheckInReadService],
})
export class EncountersModule {}
