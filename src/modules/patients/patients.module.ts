import { Module } from '@nestjs/common';
import { PatientsController } from './patients.controller';
import { PatientsService } from './patients.service';
import { EncountersModule } from '../encounters/encounters.module';
import { FhirModule } from '../../fhir/fhir.module';

@Module({
  imports: [EncountersModule, FhirModule],
  controllers: [PatientsController],
  providers: [PatientsService],
  exports: [PatientsService],
})
export class PatientsModule {}
