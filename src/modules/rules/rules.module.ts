import { Module } from '@nestjs/common';
import { RulesEngineModule } from '../../infrastructure/rules-engine/rules-engine.module';
import { PrismaModule } from '../../infrastructure/prisma/prisma.module';
import { RulesController } from './rules.controller';
import { BrvrController } from './brvr.controller';
import { RulesService } from './rules.service';

/**
 * Group K — Rules register (API Spec §5.10).
 * Functional core lives in RulesEngineModule; this module is the HTTP / authoring shell.
 */
@Module({
  imports: [PrismaModule, RulesEngineModule],
  controllers: [RulesController, BrvrController],
  providers: [RulesService],
  exports: [RulesService],
})
export class RulesModule {}
