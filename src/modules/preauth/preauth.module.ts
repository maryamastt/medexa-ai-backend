import { Module, forwardRef } from '@nestjs/common';
import { PreauthController } from './preauth.controller';
import { PreauthService } from './preauth.service';
import { PreauthAgent } from './services/preauth-agent';
import { EligibilityModule } from '../eligibility/eligibility.module';

@Module({
  imports: [forwardRef(() => EligibilityModule)],
  controllers: [PreauthController],
  providers: [PreauthService, PreauthAgent],
  exports: [PreauthService, PreauthAgent],
})
export class PreauthModule {}
