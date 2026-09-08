import { Module, forwardRef } from '@nestjs/common';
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
import { ContinuityOfCareService } from './services/continuity-of-care.service';
import { VisitService } from './visit.service';
import { ServiceOrderService } from './services/service-order.service';
import { VisitsController } from './visits.controller';
import {
  FhirStructuralValidator,
} from './ports/fhir-structural.validator';
import {
  TerminologyValidator,
} from './ports/terminology.validator';
import { EncounterIdempotencyStore } from './services/idempotency.store';
import { FhirModule } from '../../fhir/fhir.module';
import { FhirR4StructuralValidator } from './adapters/fhir-r4-structural.validator';
import { CanonicalTerminologyValidator } from './adapters/canonical-terminology.validator';

@Module({
  imports: [
    CommonModule,
    CacheModule,
    TypeOrmModule.forFeature([Facility, Patient, Payer, Coverage, Visit]),
    forwardRef(() => EligibilityModule),
    FhirModule,
  ],
  controllers: [EncountersController, VisitsController, CheckInReadController],
  providers: [
    EncountersService,
    VisitService,
    ServiceOrderService,
    CheckInReadService,
    ContinuityOfCareService,
    EncounterIdempotencyStore,
    { provide: FhirStructuralValidator, useClass: FhirR4StructuralValidator },
    { provide: TerminologyValidator, useClass: CanonicalTerminologyValidator },
  ],
  exports: [EncountersService, VisitService, CheckInReadService, ContinuityOfCareService, forwardRef(() => EligibilityModule)],
})
export class EncountersModule {}
