import { Module } from '@nestjs/common';
import { EligibilityController } from './eligibility.controller';
import { EligibilityService } from './eligibility.service';
import { EligibilityAgent } from './services/eligibility-agent';
import { EligibilityRules } from './services/eligibility-rules';
import { MockPayerService } from './services/mock-payer-service';
import { RulesEngineModule } from '../../infrastructure/rules-engine/rules-engine.module';

@Module({
  imports: [RulesEngineModule],
  controllers: [EligibilityController],
  providers: [
    EligibilityService,
    EligibilityAgent,
    EligibilityRules,
    MockPayerService,
  ],
  exports: [EligibilityService, EligibilityAgent],
})
export class EligibilityModule {}
