import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { EligibilityController } from './eligibility.controller';
import { EligibilityService } from './eligibility.service';
import { EligibilityRules } from './services/eligibility-rules';
import { EligibilityDownstreamHandoffService } from './services/eligibility-downstream-handoff.service';
import { Facility } from '../encounters/entities/facility.entity';
import { Patient } from '../encounters/entities/patient.entity';
import { Payer } from '../encounters/entities/payer.entity';
import { Coverage } from '../encounters/entities/coverage.entity';
import { Visit } from '../encounters/entities/visit.entity';
import { EligibilityCheck } from './entities/eligibility-check.entity';
import { EligibilityCheckItem } from './entities/eligibility-check-item.entity';
import { EligibilityBenefit } from './entities/eligibility-benefit.entity';
import { EligibilityCandidate } from './entities/eligibility-candidate.entity';
import { EligibilityRoutingIntent } from './entities/eligibility-routing-intent.entity';
import { EligibilityBypass } from './entities/eligibility-bypass.entity';
import { EligibilityReview } from './entities/eligibility-review.entity';
import { MockPayerAdapter } from './adapters/mock-payer.adapter';
import { EdchPayerAdapter } from './adapters/edch-payer.adapter';
import { PayerAdapterFactory } from './adapters/payer-adapter.factory';
import { EligibilityQaSeeder } from './qa/eligibility-qa-seeder.service';
import { QueueModule } from '../../infrastructure/queue/queue.module';
import { PrismaModule } from '../../infrastructure/database/prisma.module';
import { DemoRunModule } from '../demo_run/demo-run.module';
import { EventsModule } from '../../infrastructure/events/events.module';

@Module({
  imports: [
    QueueModule,
    EventsModule,
    PrismaModule,
    forwardRef(() => DemoRunModule),
    TypeOrmModule.forFeature([
      Facility, Patient, Payer, Coverage, Visit, EligibilityCheck, EligibilityCheckItem,
      EligibilityBenefit, EligibilityCandidate, EligibilityRoutingIntent, EligibilityBypass,
      EligibilityReview,
    ]),
  ],
  controllers: [EligibilityController],
  providers: [
    EligibilityService,
    EligibilityRules,
    EligibilityDownstreamHandoffService,
    MockPayerAdapter,
    EdchPayerAdapter,
    PayerAdapterFactory,
    EligibilityQaSeeder,
  ],
  exports: [EligibilityService, EligibilityQaSeeder, EligibilityDownstreamHandoffService],
})
export class EligibilityModule {}
