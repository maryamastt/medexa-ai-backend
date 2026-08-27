import { Module, forwardRef } from '@nestjs/common';
import { RulesEngineModule } from '../../infrastructure/rules-engine/rules-engine.module';
import { EligibilityModule } from '../eligibility/eligibility.module';
import { PreauthController } from './preauth.controller';
import { PreauthService } from './preauth.service';
import { PreauthAgent } from './services/preauth-agent';

@Module({
  imports: [RulesEngineModule, forwardRef(() => EligibilityModule)],
  controllers: [PreauthController],
  providers: [PreauthService, PreauthAgent],
  exports: [PreauthService, PreauthAgent],
})
export class PreauthModule {}
