import { Module } from '@nestjs/common';
import { DenialsController } from './denials.controller';
import { DenialsService } from './denials.service';
import { AppealsAgent } from './services/appeals-agent';

@Module({
  controllers: [DenialsController],
  providers: [DenialsService, AppealsAgent],
  exports: [DenialsService, AppealsAgent],
})
export class DenialsModule {}
