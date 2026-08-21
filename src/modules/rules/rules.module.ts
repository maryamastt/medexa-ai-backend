import { Module } from '@nestjs/common';
import { RulesController } from './rules.controller';
import { RulesService } from './rules.service';

/**
 * NestJS domain module skeleton.
 * Controllers, services, DTOs, and entities will be filled from the Medexa API spec.
 */
@Module({
  controllers: [RulesController],
  providers: [RulesService],
  exports: [RulesService],
})
export class RulesModule {}
