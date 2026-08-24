import { Module } from '@nestjs/common';
import { RulesEngineModule } from '../../infrastructure/rules-engine/rules-engine.module';
import { DenialsController } from './denials.controller';
import { DenialsService } from './denials.service';
import { AppealsAgent } from './services/appeals-agent';

@Module({
  imports: [RulesEngineModule],
  controllers: [DenialsController],
  providers: [DenialsService, AppealsAgent],
  exports: [DenialsService, AppealsAgent],
})
export class DenialsModule {}
