import { Module } from '@nestjs/common';
import { RulesEngineModule } from '../../infrastructure/rules-engine/rules-engine.module';
import { PreauthController } from './preauth.controller';
import { PreauthService } from './preauth.service';
import { PreauthAgent } from './services/preauth-agent';

@Module({
  imports: [RulesEngineModule],
  controllers: [PreauthController],
  providers: [PreauthService, PreauthAgent],
  exports: [PreauthService, PreauthAgent],
})
export class PreauthModule {}
