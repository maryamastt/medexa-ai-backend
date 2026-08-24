import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EncountersController } from './encounters.controller';
import { EncountersService } from './encounters.service';
import { EligibilityModule } from '../eligibility/eligibility.module';
import { Facility } from './entities/facility.entity';
import { Patient } from './entities/patient.entity';
import { Payer } from './entities/payer.entity';
import { Coverage } from './entities/coverage.entity';
import { Visit } from './entities/visit.entity';

/**
 * NestJS domain module skeleton.
 * Controllers, services, DTOs, and entities will be filled from the Medexa API spec.
 */
@Module({
  imports: [TypeOrmModule.forFeature([Facility, Patient, Payer, Coverage, Visit]), EligibilityModule],
  controllers: [EncountersController],
  providers: [EncountersService],
  exports: [EncountersService],
})
export class EncountersModule {}
