import { Module } from '@nestjs/common';
import { RulesEngineModule } from '../../infrastructure/rules-engine/rules-engine.module';
import { BrvrController } from './brvr.controller';
import { RulesController } from './rules.controller';
import { RulesService } from './rules.service';

@Module({
  imports: [RulesEngineModule],
  controllers: [RulesController, BrvrController],
  providers: [RulesService],
  exports: [RulesService],
})
export class RulesModule {}
